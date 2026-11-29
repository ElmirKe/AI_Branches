package org.example;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.function.Consumer;
import java.util.function.Function;

/**
 * HTTP-слой для фронтенда (встроенный сервер JDK, без Spring).
 *
 * <pre>
 * GET  /api/health  -> {"status":"ok"}
 * POST /api/chat    тело: {"messages":[{"role":"user|assistant","content":"..."}, ...]}
 *                   ответ: {"answer":"..."}  или  {"error":"..."}
 * POST /api/chat/stream  то же тело; ответ — поток событий (text/event-stream):
 *                   data: {"delta":"кусочек"} ... data: {"done":true}  или  data: {"error":"..."}
 * POST /api/title   тело: {"kind":"chat|family","texts":["...", ...]}
 *                   ответ: {"title":"..."}  — короткое название по смыслу (до 5 слов)
 * </pre>
 *
 * Фронтенд присылает ТОЛЬКО родословную ветки (путь от корня до вопроса),
 * поэтому сервер ничего не хранит и не знает про соседние ветки.
 * Последнее сообщение в списке обязано быть от пользователя.
 */
public final class ApiServer {

    static final int MAX_BODY_BYTES = 8_000_000; // с картинками запрос бывает несколько мегабайт
    /** столько картинок за раз принимает модель-зрение на Groq; более старые отбрасываются */
    static final int MAX_IMAGES = 3;
    static final int MAX_IMAGE_CHARS = 3_000_000;
    static final int MAX_MESSAGES = 200;
    static final int MAX_CONTENT_CHARS = 20_000;

    private final Function<List<Message>, String> ai;
    private final StreamingAi streaming;
    private final Set<String> allowedOrigins;

    /** «история -> ответ», который отдаёт текст кусочками по мере генерации. */
    @FunctionalInterface
    public interface StreamingAi {
        String ask(List<Message> history, Consumer<String> onDelta);
    }

    /**
     * @param ai             функция «история -> ответ ИИ» (в проде это AIService::ask)
     * @param allowedOrigins адреса фронтенда, которым разрешён доступ из браузера (CORS);
     *                       "*" разрешает всем
     */
    public ApiServer(Function<List<Message>, String> ai, Set<String> allowedOrigins) {
        // без потоковой модели ответ отдаётся одним куском
        this(ai, (history, onDelta) -> {
            String answer = ai.apply(history);
            if (answer != null && !answer.isBlank()) {
                onDelta.accept(answer);
            }
            return answer;
        }, allowedOrigins);
    }

    public ApiServer(Function<List<Message>, String> ai, StreamingAi streaming, Set<String> allowedOrigins) {
        this.ai = ai;
        this.streaming = streaming;
        this.allowedOrigins = allowedOrigins;
    }

    public HttpServer start(int port) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress(port), 0);
        server.createContext("/api/health", this::handleHealth);
        server.createContext("/api/chat/stream", this::handleChatStream);
        server.createContext("/api/chat", this::handleChat);
        server.createContext("/api/title", this::handleTitle);
        server.setExecutor(Executors.newFixedThreadPool(8));
        server.start();
        return server;
    }

    // ---------------------------------------------------------------- handlers

    private void handleHealth(HttpExchange ex) throws IOException {
        try {
            if (handlePreflight(ex)) {
                return;
            }
            if (!"GET".equals(ex.getRequestMethod())) {
                sendJson(ex, 405, "{\"error\":\"Только GET\"}", "GET, OPTIONS");
                return;
            }
            sendJson(ex, 200, "{\"status\":\"ok\"}", null);
        } finally {
            ex.close();
        }
    }

    private void handleChat(HttpExchange ex) throws IOException {
        try {
            if (handlePreflight(ex)) {
                return;
            }
            if (!"POST".equals(ex.getRequestMethod())) {
                sendJson(ex, 405, error("Только POST"), "POST, OPTIONS");
                return;
            }

            // Читаем не больше лимита: считаем реальные байты, а не доверяем Content-Length
            // (иначе chunked-запрос без Content-Length обошёл бы ограничение).
            byte[] raw = ex.getRequestBody().readNBytes(MAX_BODY_BYTES + 1);
            if (raw.length > MAX_BODY_BYTES) {
                sendJson(ex, 413, error("Запрос слишком большой"), null);
                return;
            }

            List<Message> history;
            try {
                history = prepareHistory(new String(raw, StandardCharsets.UTF_8));
            } catch (BadRequest | Json.ParseException e) {
                sendJson(ex, 400, error(e.getMessage()), null);
                return;
            }

            long t0 = System.currentTimeMillis();
            String answer;
            try {
                answer = ai.apply(history);
            } catch (AiException e) {
                // Текст такой ошибки уже безопасен и понятен пользователю.
                System.err.println("[api] ИИ: " + e.getMessage());
                sendJson(ex, 502, error(e.getMessage()), null);
                return;
            } catch (RuntimeException e) {
                // Подробности — только в лог сервера: в тексте ошибки SDK могут быть детали запроса.
                System.err.println("[api] ИИ вернул ошибку: " + e);
                sendJson(ex, 502, error("ИИ-сервис не ответил. Подробности в логе сервера."), null);
                return;
            }
            if (answer == null || answer.isBlank()) {
                sendJson(ex, 502, error("ИИ вернул пустой ответ"), null);
                return;
            }
            System.out.println("[api] /api/chat: " + history.size() + " сообщ., "
                    + (System.currentTimeMillis() - t0) + " мс");
            sendJson(ex, 200, "{\"answer\":" + Json.quote(answer) + "}", null);
        } finally {
            ex.close();
        }
    }

    /** История из тела запроса + системные правила (язык, фокус ветки). */
    static List<Message> prepareHistory(String body) {
        List<Message> history = parseHistory(body);
        // правила идут первыми, как системные инструкции
        history.add(0, new Message(0, 0, "system", OpenAiClient.languageRule(parseLang(body))));
        String focus = parseFocus(body);
        if (focus != null) {
            history.add(1, new Message(0, 0, "system", focusRule(focus)));
        }
        return history;
    }

    /** Пункт плана, которому посвящена ветка (последний указанный в истории), или null. */
    static String parseFocus(String body) {
        String focus = null;
        if (Json.parse(body) instanceof Map<?, ?> obj && obj.get("messages") instanceof List<?> list) {
            for (Object item : list) {
                if (item instanceof Map<?, ?> m && m.get("focus") instanceof String f && !f.isBlank()) {
                    focus = f.length() > 300 ? f.substring(0, 300) : f.strip();
                }
            }
        }
        return focus;
    }

    /** Ветка, созданная кнопкой «Разложить», работает только над своим пунктом. */
    static String focusRule(String focus) {
        return "Focus rule: this conversation branch is dedicated to ONE item of the plan given earlier: \""
                + focus.replace('"', '\'') + "\". Work only on this item: go deeper, give concrete options, "
                + "examples, pros and cons and practical steps within it. Do not suggest moving on to the other "
                + "items of that plan and do not list them as next steps, unless the user explicitly asks to move on "
                + "or this item is fully finished. Any next steps you suggest must stay inside this item.";
    }

    private void handleChatStream(HttpExchange ex) throws IOException {
        try {
            if (handlePreflight(ex)) {
                return;
            }
            if (!"POST".equals(ex.getRequestMethod())) {
                sendJson(ex, 405, error("Только POST"), "POST, OPTIONS");
                return;
            }
            byte[] raw = ex.getRequestBody().readNBytes(MAX_BODY_BYTES + 1);
            if (raw.length > MAX_BODY_BYTES) {
                sendJson(ex, 413, error("Запрос слишком большой"), null);
                return;
            }
            List<Message> history;
            try {
                history = prepareHistory(new String(raw, StandardCharsets.UTF_8));
            } catch (BadRequest | Json.ParseException e) {
                sendJson(ex, 400, error(e.getMessage()), null);
                return;
            }

            addCors(ex);
            ex.getResponseHeaders().set("Content-Type", "text/event-stream; charset=utf-8");
            ex.getResponseHeaders().set("Cache-Control", "no-cache");
            ex.getResponseHeaders().set("X-Accel-Buffering", "no"); // прокси не должны копить поток
            ex.sendResponseHeaders(200, 0);
            OutputStream os = ex.getResponseBody();
            long t0 = System.currentTimeMillis();
            try {
                String answer = streaming.ask(history, delta -> event(os, "{\"delta\":" + Json.quote(delta) + "}"));
                if (answer == null || answer.isBlank()) {
                    event(os, error("ИИ вернул пустой ответ"));
                } else {
                    event(os, "{\"done\":true}");
                }
                System.out.println("[api] /api/chat/stream: " + history.size() + " сообщ., "
                        + (System.currentTimeMillis() - t0) + " мс");
            } catch (AiException e) {
                System.err.println("[api] ИИ: " + e.getMessage());
                event(os, error(e.getMessage()));
            } catch (java.io.UncheckedIOException e) {
                System.err.println("[api] пользователь закрыл соединение");
            } catch (RuntimeException e) {
                System.err.println("[api] ИИ вернул ошибку: " + e);
                event(os, error("ИИ-сервис не ответил. Подробности в логе сервера."));
            }
        } catch (java.io.UncheckedIOException e) {
            System.err.println("[api] поток прерван: " + e.getCause());
        } finally {
            ex.close();
        }
    }

    /** Одно событие потока; сразу отправляется в сеть. */
    private static void event(OutputStream os, String json) {
        try {
            os.write(("data: " + json + "\n\n").getBytes(StandardCharsets.UTF_8));
            os.flush();
        } catch (IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }

    // -------------------------------------------------------------------- title

    static final int MAX_TITLE_TEXTS = 8;
    static final int MAX_TITLE_TEXT_CHARS = 1500;

    private void handleTitle(HttpExchange ex) throws IOException {
        try {
            if (handlePreflight(ex)) {
                return;
            }
            if (!"POST".equals(ex.getRequestMethod())) {
                sendJson(ex, 405, error("Только POST"), "POST, OPTIONS");
                return;
            }
            byte[] raw = ex.getRequestBody().readNBytes(MAX_BODY_BYTES + 1);
            if (raw.length > MAX_BODY_BYTES) {
                sendJson(ex, 413, error("Запрос слишком большой"), null);
                return;
            }

            String prompt;
            try {
                prompt = buildTitlePrompt(new String(raw, StandardCharsets.UTF_8));
            } catch (BadRequest | Json.ParseException e) {
                sendJson(ex, 400, error(e.getMessage()), null);
                return;
            }

            String answer;
            try {
                answer = ai.apply(List.of(new Message(1, 0, "user", prompt)));
            } catch (AiException e) {
                System.err.println("[api] title: " + e.getMessage());
                sendJson(ex, 502, error(e.getMessage()), null);
                return;
            } catch (RuntimeException e) {
                System.err.println("[api] title: ИИ вернул ошибку: " + e);
                sendJson(ex, 502, error("ИИ-сервис не ответил. Подробности в логе сервера."), null);
                return;
            }
            String title = cleanTitle(answer);
            if (title.isEmpty()) {
                sendJson(ex, 502, error("ИИ не придумал название"), null);
                return;
            }
            sendJson(ex, 200, "{\"title\":" + Json.quote(title) + "}", null);
        } finally {
            ex.close();
        }
    }

    static String buildTitlePrompt(String body) {
        Object root = Json.parse(body);
        if (!(root instanceof Map<?, ?> obj)) {
            throw new BadRequest("Ожидался JSON-объект с полями kind и texts");
        }
        Object kind = obj.get("kind");
        if (!"chat".equals(kind) && !"family".equals(kind)) {
            throw new BadRequest("kind должен быть \"chat\" или \"family\"");
        }
        if (!(obj.get("texts") instanceof List<?> list) || list.isEmpty() || list.size() > MAX_TITLE_TEXTS) {
            throw new BadRequest("texts должен быть массивом из 1.." + MAX_TITLE_TEXTS + " строк");
        }
        List<String> texts = new ArrayList<>();
        for (Object o : list) {
            if (!(o instanceof String t) || t.isBlank()) {
                throw new BadRequest("Каждый элемент texts должен быть непустой строкой");
            }
            texts.add(t.length() > MAX_TITLE_TEXT_CHARS ? t.substring(0, MAX_TITLE_TEXT_CHARS) : t);
        }
        String langLine = "en".equals(parseLangValue(obj.get("lang")))
                ? "- на английском языке (English), даже если сообщение на другом языке;\n"
                : "- на русском языке, даже если сообщение на другом языке;\n";
        StringBuilder sb = new StringBuilder();
        if ("chat".equals(kind)) {
            sb.append("""
                    Придумай название чата по первому сообщению пользователя.
                    Требования:
                    - передай СМЫСЛ запроса (о чём он или чего хочет), а не копируй текст;
                    - максимум 4 слова, лучше 2-3;
                    %s- без кавычек, точки, эмодзи и пояснений.
                    Верни только само название.

                    Сообщение пользователя:
                    <<<
                    """.formatted(langLine));
            sb.append(texts.get(0)).append("\n>>>");
        } else {
            sb.append("""
                    Ниже сообщение ассистента и части, которые разошлись в отдельные ветки диалога.
                    Придумай общее название этой группы веток по смыслу.
                    Требования:
                    - максимум 3 слова;
                    %s- без кавычек, точки, эмодзи и пояснений.
                    Верни только само название.

                    Сообщение:
                    <<<
                    """.formatted(langLine));
            sb.append(texts.get(0)).append("\n>>>");
            if (texts.size() > 1) {
                sb.append("\n\nВетки:");
                for (int i = 1; i < texts.size(); i++) {
                    sb.append("\n- ").append(texts.get(i).replace('\n', ' '));
                }
            }
        }
        return sb.toString();
    }

    /** Из ответа модели делает аккуратное короткое название: одна строка, без кавычек и точки, до 5 слов. */
    static String cleanTitle(String raw) {
        if (raw == null) {
            return "";
        }
        String line = "";
        for (String l : raw.split("\\R")) {
            if (!l.isBlank()) {
                line = l.strip();
                break;
            }
        }
        line = line.replaceAll("^[#*>\\-\\s\"'«»“”„`]+", "")
                .replaceAll("[\\s\"'«»“”„`*.!,;:]+$", "")
                .replaceAll("(?iu)^(название|title)\\s*[:\\-—]\\s*", "")
                .replaceAll("\\s+", " ")
                .strip();
        String[] words = line.split(" ");
        if (words.length > 5) {
            line = String.join(" ", java.util.Arrays.copyOf(words, 5));
        }
        if (line.length() > 40) {
            line = line.substring(0, 40).strip();
        }
        return line;
    }

    // ----------------------------------------------------------------- parsing

    static final class BadRequest extends RuntimeException {
        BadRequest(String message) {
            super(message);
        }
    }

    /** Язык интерфейса из тела запроса: "ru", "en" или null, если не указан. */
    static String parseLang(String body) {
        Object root = Json.parse(body);
        return root instanceof Map<?, ?> obj ? parseLangValue(obj.get("lang")) : null;
    }

    static String parseLangValue(Object v) {
        return "ru".equals(v) || "en".equals(v) ? (String) v : null;
    }

    /** Оставляет только последние limit картинок истории; у более ранних сообщений картинки убираются. */
    static List<Message> keepLastImages(List<Message> history, int limit) {
        int left = limit;
        List<Message> out = new ArrayList<>(history);
        for (int i = out.size() - 1; i >= 0; i--) {
            Message m = out.get(i);
            List<String> imgs = m.getImages();
            if (imgs.isEmpty()) {
                continue;
            }
            int keep = Math.min(left, imgs.size());
            left -= keep;
            if (keep < imgs.size()) {
                String note = m.getContent().isBlank() ? "(картинка)" : m.getContent() + "\n(к сообщению была приложена картинка)";
                out.set(i, new Message(m.getId(), m.getBranchId(), m.getRole(), keep == 0 ? note : m.getContent(),
                        imgs.subList(imgs.size() - keep, imgs.size())));
            }
        }
        return out;
    }

    static List<Message> parseHistory(String body) {
        Object root = Json.parse(body);
        if (!(root instanceof Map<?, ?> obj)) {
            throw new BadRequest("Ожидался JSON-объект с полем messages");
        }
        if (!(obj.get("messages") instanceof List<?> list) || list.isEmpty()) {
            throw new BadRequest("Поле messages должно быть непустым массивом");
        }
        if (list.size() > MAX_MESSAGES) {
            throw new BadRequest("Слишком длинная история (максимум " + MAX_MESSAGES + ")");
        }
        List<Message> out = new ArrayList<>();
        int id = 1;
        for (Object item : list) {
            if (!(item instanceof Map<?, ?> m)) {
                throw new BadRequest("Каждое сообщение должно быть объектом");
            }
            if (!(m.get("role") instanceof String role)
                    || !(role.equals("user") || role.equals("assistant"))) {
                throw new BadRequest("role должен быть \"user\" или \"assistant\"");
            }
            List<String> images = new ArrayList<>();
            if (m.get("images") instanceof List<?> imgs) {
                for (Object img : imgs) {
                    if (img instanceof String s && s.length() <= MAX_IMAGE_CHARS
                            && (s.startsWith("data:image/") || s.startsWith("https://"))) {
                        images.add(s);
                    } else {
                        throw new BadRequest("Картинка должна быть data:image/... или https-ссылкой до 3 МБ");
                    }
                }
            }
            if (!(m.get("content") instanceof String content) || (content.isBlank() && images.isEmpty())) {
                throw new BadRequest("content должен быть непустой строкой");
            }
            if (content.length() > MAX_CONTENT_CHARS) {
                throw new BadRequest("Сообщение длиннее " + MAX_CONTENT_CHARS + " символов");
            }
            out.add(new Message(id++, 0, role, content, "user".equals(role) ? images : List.of()));
        }
        if (!"user".equals(out.get(out.size() - 1).getRole())) {
            throw new BadRequest("Последнее сообщение должно быть от пользователя");
        }
        return keepLastImages(out, MAX_IMAGES);
    }

    // -------------------------------------------------------------------- CORS

    /** Отвечает на предзапрос браузера (OPTIONS). Возвращает true, если запрос обработан. */
    private boolean handlePreflight(HttpExchange ex) throws IOException {
        if (!"OPTIONS".equals(ex.getRequestMethod())) {
            return false;
        }
        addCors(ex);
        ex.getResponseHeaders().set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        ex.getResponseHeaders().set("Access-Control-Allow-Headers", "Content-Type");
        ex.getResponseHeaders().set("Access-Control-Max-Age", "600");
        ex.sendResponseHeaders(204, -1);
        return true;
    }

    private void addCors(HttpExchange ex) {
        String origin = ex.getRequestHeaders().getFirst("Origin");
        ex.getResponseHeaders().add("Vary", "Origin");
        if (origin == null) {
            return;
        }
        if (allowedOrigins.contains("*")) {
            ex.getResponseHeaders().set("Access-Control-Allow-Origin", "*");
        } else if (allowedOrigins.contains(origin)) {
            ex.getResponseHeaders().set("Access-Control-Allow-Origin", origin);
        }
    }

    // ----------------------------------------------------------------- helpers

    private static String error(String message) {
        return "{\"error\":" + Json.quote(message) + "}";
    }

    private void sendJson(HttpExchange ex, int status, String json, String allow) throws IOException {
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        addCors(ex);
        ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        if (allow != null) {
            ex.getResponseHeaders().set("Allow", allow);
        }
        ex.sendResponseHeaders(status, bytes.length);
        try (OutputStream os = ex.getResponseBody()) {
            os.write(bytes);
        }
    }
}
