package org.example;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;
import java.util.regex.Pattern;

/**
 * Клиент для любого провайдера с OpenAI-совместимым API (POST {base}/chat/completions):
 * Groq (Qwen, GPT-OSS), Moonshot (Kimi), NVIDIA NIM (Kimi K2), DeepSeek, OpenRouter и т. д.
 * Провайдер меняется тремя переменными окружения, код трогать не нужно.
 *
 * У каждой попытки свой таймаут. При перегрузке (429/5xx), 404 или сетевой ошибке берётся
 * следующая модель из списка. Ключ уходит только в заголовке Authorization и не попадает в логи.
 */
public final class OpenAiClient {

    public static final String DEFAULT_BASE_URL = "https://api.groq.com/openai/v1";
    /**
     * Порядок моделей (Groq, ноябрь 2026): у каждой свой лимит 8–12 тыс. токенов в минуту,
     * поэтому при перегрузке одной запрос уходит следующей.
     */
    public static final List<String> DEFAULT_MODELS = List.of(
            "qwen/qwen3.8-27b", "openai/gpt-oss-120b", "llama-3.3-70b-versatile", "openai/gpt-oss-20b");
    /** Сколько символов истории отправлять: бесплатный лимит Groq — 8 тыс. токенов в минуту на модель. */
    static final int MAX_HISTORY_CHARS = 9_000;
    static final int MAX_ANSWER_TOKENS = 2048;
    /** модели, которые видят картинки (Groq, ноябрь 2026) */
    public static final List<String> DEFAULT_VISION_MODELS = List.of("qwen/qwen3.8-27b");

    private static final Pattern SAFE_MODEL = Pattern.compile("[A-Za-z0-9._:/-]{1,100}");
    private static final Pattern THINK = Pattern.compile("(?s)<think>.*?</think>");

    private final String apiKey;
    private final List<String> models;
    private final List<String> visionModels;
    private final String baseUrl;
    private final Duration attemptTimeout;
    private final Duration totalTimeout;
    private final HttpClient http;

    public OpenAiClient(String apiKey, List<String> models, String baseUrl) {
        this(apiKey, models, DEFAULT_VISION_MODELS, baseUrl, Duration.ofSeconds(20), Duration.ofSeconds(40));
    }

    public OpenAiClient(String apiKey, List<String> models, List<String> visionModels, String baseUrl) {
        this(apiKey, models, visionModels, baseUrl, Duration.ofSeconds(20), Duration.ofSeconds(40));
    }

    public OpenAiClient(String apiKey, List<String> models, String baseUrl,
                        Duration attemptTimeout, Duration totalTimeout) {
        this(apiKey, models, DEFAULT_VISION_MODELS, baseUrl, attemptTimeout, totalTimeout);
    }

    public OpenAiClient(String apiKey, List<String> models, List<String> visionModels, String baseUrl,
                        Duration attemptTimeout, Duration totalTimeout) {
        if (apiKey == null || apiKey.isBlank()) {
            throw new IllegalArgumentException("Пустой ключ ИИ");
        }
        if (models == null || models.isEmpty()) {
            throw new IllegalArgumentException("Пустой список моделей");
        }
        if (visionModels == null || visionModels.isEmpty()) {
            visionModels = DEFAULT_VISION_MODELS;
        }
        for (String m : concat(models, visionModels)) {
            if (!SAFE_MODEL.matcher(m).matches()) {
                throw new IllegalArgumentException("Недопустимое имя модели: " + m);
            }
        }
        this.apiKey = apiKey.trim();
        this.models = List.copyOf(models);
        this.visionModels = List.copyOf(visionModels);
        this.baseUrl = baseUrl.endsWith("/") ? baseUrl.substring(0, baseUrl.length() - 1) : baseUrl;
        this.attemptTimeout = attemptTimeout;
        this.totalTimeout = totalTimeout;
        this.http = HttpClient.newBuilder()
                .version(HttpClient.Version.HTTP_1_1)
                .connectTimeout(Duration.ofSeconds(8))
                .build();
    }

    private static List<String> concat(List<String> a, List<String> b) {
        List<String> all = new ArrayList<>(a);
        all.addAll(b);
        return all;
    }

    /** История (последнее — от пользователя) -> ответ модели. */
    public String ask(List<Message> history) {
        return askStream(history, null);
    }

    /**
     * То же, но ответ приходит кусочками: каждый новый кусок текста отдаётся в onDelta
     * (если onDelta == null — обычный запрос целиком).
     */
    public String askStream(List<Message> history, Consumer<String> onDelta) {
        history = fitToBudget(history, MAX_HISTORY_CHARS);
        boolean withImages = history.stream().anyMatch(m -> !m.getImages().isEmpty());
        if (!withImages) {
            return askModels(models, history, totalTimeout, onDelta);
        }
        // есть картинки — отвечает модель-зрение; если она перегружена (на бесплатном Groq лимит у неё
        // маленький), отвечает обычная модель, а картинки заменяются пометкой
        try {
            return askModels(visionModels, history, totalTimeout.dividedBy(2), onDelta);
        } catch (AiException.Unavailable e) {
            System.err.println("[ai] модель для картинок недоступна, отвечаем без картинок");
            return askModels(models, withoutImages(history), totalTimeout.dividedBy(2), onDelta);
        }
    }

    /**
     * Длинная ветка не влезает в лимит бесплатного Groq (ошибка 413/429 примерно после 20 ответов).
     * Оставляем системные правила, первый вопрос (тему ветки) и самые свежие сообщения,
     * а середину заменяем пометкой.
     */
    static List<Message> fitToBudget(List<Message> history, int maxChars) {
        List<Message> system = new ArrayList<>();
        List<Message> dialog = new ArrayList<>();
        for (Message m : history) {
            ("system".equals(m.getRole()) ? system : dialog).add(m);
        }
        int total = dialog.stream().mapToInt(m -> m.getContent().length()).sum();
        if (total <= maxChars || dialog.size() <= 2) {
            return history;
        }
        Message first = dialog.get(0);
        int left = maxChars - Math.min(first.getContent().length(), maxChars / 4);
        List<Message> tail = new ArrayList<>();
        for (int i = dialog.size() - 1; i > 0; i--) {
            int len = dialog.get(i).getContent().length();
            if (!tail.isEmpty() && len > left) {
                break;
            }
            tail.add(0, dialog.get(i));
            left -= len;
        }
        // ветка должна продолжаться с ответа ИИ, иначе подряд окажутся две реплики пользователя
        while (tail.size() > 1 && "user".equals(tail.get(0).getRole())
                && tail.get(0) != dialog.get(dialog.size() - 1)) {
            tail.remove(0);
        }
        List<Message> out = new ArrayList<>(system);
        String firstText = first.getContent().length() > maxChars / 4
                ? first.getContent().substring(0, maxChars / 4) + "…" : first.getContent();
        out.add(new Message(first.getId(), first.getBranchId(), first.getRole(), firstText, first.getImages()));
        int skipped = dialog.size() - 1 - tail.size();
        if (skipped > 0) {
            out.add(new Message(0, 0, "assistant",
                    "[Ещё " + skipped + " сообщ. этой ветки опущено, чтобы уместиться в лимит. Опирайся на последние сообщения.]"));
        }
        out.addAll(tail);
        System.err.println("[ai] длинная ветка: отправлено " + (out.size() - system.size()) + " из " + dialog.size() + " сообщений");
        return out;
    }

    /** Та же история, но картинки заменены пометкой для модели. */
    static List<Message> withoutImages(List<Message> history) {
        List<Message> out = new ArrayList<>();
        for (Message m : history) {
            if (m.getImages().isEmpty()) {
                out.add(m);
                continue;
            }
            String note = "[к сообщению приложена картинка, но сейчас ты её не видишь: если она нужна для ответа, "
                    + "честно скажи об этом и попроси повторить попытку через минуту]";
            String text = m.getContent().isBlank() ? note : m.getContent() + "\n" + note;
            out.add(new Message(m.getId(), m.getBranchId(), m.getRole(), text));
        }
        return out;
    }

    private String askModels(List<String> models, List<Message> history, Duration budget, Consumer<String> onDelta) {
        long deadline = System.nanoTime() + budget.toNanos();
        String lastProblem = "нет ответа";
        // модели, которые отклонили именно этот запрос (400): повторять их бессмысленно
        java.util.Set<String> rejected = new java.util.HashSet<>();
        String rejectedDetail = null;
        boolean otherProblems = false;

        for (int round = 0; round < 2; round++) {
            for (String model : models) {
                if (rejected.contains(model)) {
                    continue;
                }
                long left = deadline - System.nanoTime();
                if (left < Duration.ofSeconds(2).toNanos()) {
                    throw new AiException.Unavailable("ИИ сейчас перегружен и не успел ответить. Попробуйте ещё раз через минуту.");
                }
                Duration timeout = Duration.ofNanos(Math.min(left, attemptTimeout.toNanos()));
                boolean withReasoning = true;
                for (int attempt = 0; attempt < 2; attempt++) {
                    try {
                        String body = buildRequest(model, history, withReasoning, onDelta != null);
                        HttpRequest req = HttpRequest.newBuilder(URI.create(baseUrl + "/chat/completions"))
                                .timeout(timeout)
                                .header("Content-Type", "application/json")
                                .header("Authorization", "Bearer " + apiKey)
                                .POST(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8))
                                .build();
                        int code;
                        String respBody;
                        String text;
                        if (onDelta == null) {
                            HttpResponse<String> resp = http.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
                            code = resp.statusCode();
                            respBody = resp.body();
                            text = code == 200 ? extractAnswer(respBody) : null;
                        } else {
                            HttpResponse<java.util.stream.Stream<String>> resp =
                                    http.send(req, HttpResponse.BodyHandlers.ofLines());
                            code = resp.statusCode();
                            if (code == 200) {
                                respBody = "";
                                text = readStream(resp.body(), onDelta, model);
                            } else {
                                try (java.util.stream.Stream<String> lines = resp.body()) {
                                    respBody = String.join("\n", lines.toList());
                                }
                                text = null;
                            }
                        }
                        if (code == 200) {
                            if (text != null) {
                                return text;
                            }
                            lastProblem = "модель " + model + " вернула пустой ответ";
                            System.err.println("[ai] " + lastProblem);
                            break;
                        }
                        String detail = errorMessage(respBody);
                        System.err.println("[ai] " + model + " -> HTTP " + code + ": " + detail);
                        // модель не знает параметр рассуждений: повторяем без него
                        if (code == 400 && withReasoning && detail.toLowerCase().contains("reasoning")) {
                            withReasoning = false;
                            continue;
                        }
                        if (code == 401 || code == 403) {
                            throw new AiException(explainFatal(code, detail));
                        }
                        if (code == 400) {
                            // например, «model called a tool»: пробуем другую модель
                            rejected.add(model);
                            rejectedDetail = detail;
                            lastProblem = "модель " + model + " отклонила запрос: " + detail;
                            break;
                        }
                        otherProblems = true;
                        lastProblem = "модель " + model + " ответила " + code;
                    } catch (AiException e) {
                        throw e; // 401/403 или обрыв уже начатого ответа: другие модели не помогут
                    } catch (java.net.http.HttpTimeoutException e) {
                        otherProblems = true;
                        lastProblem = "модель " + model + " не ответила вовремя";
                        System.err.println("[ai] " + lastProblem);
                    } catch (IOException e) {
                        otherProblems = true;
                        lastProblem = "нет связи с провайдером ИИ (" + e.getClass().getSimpleName() + ")";
                        System.err.println("[ai] " + model + ": " + e);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        throw new AiException("Запрос прерван.");
                    }
                    break;
                }
            }
        }
        System.err.println("[ai] все модели недоступны, последняя причина: " + lastProblem);
        if (!otherProblems && rejected.size() == models.size() && rejectedDetail != null) {
            throw new AiException(explainFatal(400, rejectedDetail));
        }
        throw new AiException.Unavailable("ИИ сейчас недоступен или перегружен (" + lastProblem + "). Попробуйте ещё раз через минуту.");
    }

    // ------------------------------------------------------------ request/response

    /** Для Qwen3 «думать» отключаем (иначе ответ в разы дольше), для GPT-OSS ставим минимум. */
    static String reasoningEffort(String model) {
        String m = model.toLowerCase();
        if (m.contains("qwen3")) {
            return "none";
        }
        if (m.contains("gpt-oss")) {
            return "low";
        }
        return null;
    }

    /** Инструкция для модели: язык, формат записи и честность про отсутствие интернета. */
    static final String SYSTEM_PROMPT =
            "You are Riven, a careful and friendly assistant. "
            + "Answer the question that was asked, directly and to the point; go into detail only when it helps. "
            + "Write in natural, grammatically correct language, as a well-educated native speaker would: "
            + "check spelling, agreement, cases and punctuation before you answer. "
            + "Be accurate. If you are not sure about a fact, say so instead of guessing, and never invent "
            + "names, numbers, quotes, links or sources. Work out calculations step by step and check the result. "
            + "You have no internet access: do not make up news or recent data, say that you may not know the latest information. "
            + "Format the answer in Markdown: lists and **bold** where they help, headings only for long answers, "
            + "tables only for real comparisons (short cells), code in fenced blocks with the language name. "
            + "Write every formula and math symbol in LaTeX: inline in single dollars ($x^2$), "
            + "display formulas on their own line in double dollars ($$\\frac{a}{b}$$). Do not use \\( \\) or \\[ \\].";

    /**
     * Правило языка по настройке сайта. ИИ отвечает на выбранном языке, даже если пользователь
     * пишет на другом, и переходит на другой язык, только когда пользователь сам об этом попросит.
     */
    static String languageRule(String lang) {
        if ("en".equals(lang)) {
            return "Language rule: the user's interface language is English. Always reply in English, "
                    + "even if the user writes in another language. Switch to a different language only when "
                    + "the user explicitly asks you to (for example \"answer in Russian\"), and then keep using "
                    + "that language until the user asks for another one.";
        }
        return "Правило языка: язык интерфейса пользователя русский. Всегда отвечай по-русски, даже если "
                + "пользователь пишет на другом языке. Переходи на другой язык, только когда пользователь сам "
                + "прямо об этом попросит (например, «ответь на английском»), и дальше продолжай на этом языке, "
                + "пока он не попросит другой.";
    }

    static String buildRequest(String model, List<Message> history, boolean withReasoning) {
        return buildRequest(model, history, withReasoning, false);
    }

    static String buildRequest(String model, List<Message> history, boolean withReasoning, boolean stream) {
        // Склеиваем подряд идущие реплики одной роли и начинаем с user: так принимают все провайдеры.
        List<String[]> turns = new ArrayList<>();
        List<List<String>> turnImages = new ArrayList<>();
        StringBuilder system = new StringBuilder(SYSTEM_PROMPT);
        boolean hasLanguageRule = false;
        for (Message m : history) {
            if ("system".equals(m.getRole())) {
                system.append(' ').append(m.getContent());
                hasLanguageRule = true;
                continue;
            }
            String role = "assistant".equals(m.getRole()) ? "assistant" : "user";
            if (turns.isEmpty() && role.equals("assistant")) {
                continue;
            }
            if (!turns.isEmpty() && turns.get(turns.size() - 1)[0].equals(role)) {
                String prev = turns.get(turns.size() - 1)[1];
                turns.get(turns.size() - 1)[1] = prev.isBlank() ? m.getContent()
                        : m.getContent().isBlank() ? prev : prev + "\n\n" + m.getContent();
                turnImages.get(turnImages.size() - 1).addAll(m.getImages());
            } else {
                turns.add(new String[]{role, m.getContent()});
                turnImages.add(new ArrayList<>(m.getImages()));
            }
        }
        StringBuilder sb = new StringBuilder("{\"model\":").append(Json.quote(model)).append(",\"messages\":[");
        if (!hasLanguageRule) {
            system.append(' ').append(languageRule(null));
        }
        sb.append("{\"role\":\"system\",\"content\":").append(Json.quote(system.toString())).append('}');
        for (int i = 0; i < turns.size(); i++) {
            sb.append(',');
            sb.append("{\"role\":\"").append(turns.get(i)[0]).append("\",\"content\":");
            List<String> imgs = turnImages.get(i);
            if (imgs.isEmpty()) {
                sb.append(Json.quote(turns.get(i)[1]));
            } else {
                // сообщение с картинками: массив частей «текст + изображения» (формат OpenAI / Groq)
                sb.append('[');
                boolean first = true;
                if (!turns.get(i)[1].isBlank()) {
                    sb.append("{\"type\":\"text\",\"text\":").append(Json.quote(turns.get(i)[1])).append('}');
                    first = false;
                }
                for (String url : imgs) {
                    if (!first) {
                        sb.append(',');
                    }
                    sb.append("{\"type\":\"image_url\",\"image_url\":{\"url\":").append(Json.quote(url)).append("}}");
                    first = false;
                }
                sb.append(']');
            }
            sb.append('}');
        }
        sb.append("],\"temperature\":0.6,\"max_completion_tokens\":").append(MAX_ANSWER_TOKENS);
        if (stream) {
            sb.append(",\"stream\":true");
        }
        String effort = withReasoning ? reasoningEffort(model) : null;
        if (effort != null) {
            sb.append(",\"reasoning_effort\":").append(Json.quote(effort));
        }
        return sb.append('}').toString();
    }

    /** Обрыв потока, когда часть ответа уже показана пользователю: другую модель пробовать поздно. */
    static final class StreamBroken extends AiException {
        StreamBroken() {
            super("Ответ оборвался. Попробуйте ещё раз.");
        }
    }

    /**
     * Читает поток OpenAI-формата (строки «data: {...}»), отдаёт кусочки текста без блоков <think>.
     * Возвращает весь текст или null, если модель ничего не написала.
     */
    static String readStream(java.util.stream.Stream<String> lines, Consumer<String> onDelta, String model) {
        ThinkFilter filter = new ThinkFilter();
        StringBuilder all = new StringBuilder();
        try (lines) {
            java.util.Iterator<String> it = lines.iterator();
            while (it.hasNext()) {
                String line = it.next();
                if (!line.startsWith("data:")) {
                    continue;
                }
                String data = line.substring(5).trim();
                if (data.equals("[DONE]")) {
                    break;
                }
                String piece = deltaText(data);
                if (piece == null || piece.isEmpty()) {
                    continue;
                }
                String visible = filter.feed(piece);
                if (all.length() == 0) {
                    visible = visible.stripLeading();
                }
                if (!visible.isEmpty()) {
                    all.append(visible);
                    onDelta.accept(visible);
                }
            }
        } catch (java.io.UncheckedIOException e) {
            System.err.println("[ai] " + model + ": поток оборвался: " + e.getCause());
            if (all.length() > 0) {
                throw new StreamBroken();
            }
            return null;
        }
        String rest = filter.flush();
        if (!rest.isEmpty() && !(all.length() == 0 && rest.isBlank())) {
            all.append(rest);
            onDelta.accept(rest);
        }
        String text = all.toString().strip();
        return text.isEmpty() ? null : text;
    }

    private static String deltaText(String json) {
        try {
            if (Json.parse(json) instanceof Map<?, ?> o && o.get("choices") instanceof List<?> ch && !ch.isEmpty()
                    && ch.get(0) instanceof Map<?, ?> c && c.get("delta") instanceof Map<?, ?> d
                    && d.get("content") instanceof String s) {
                return s;
            }
        } catch (Json.ParseException ignored) {
            // строка-служебка провайдера
        }
        return null;
    }

    /** Убирает из потока блоки <think>…</think>, даже если теги разрезаны между кусочками. */
    static final class ThinkFilter {
        private static final String OPEN = "<think>";
        private static final String CLOSE = "</think>";
        private final StringBuilder buf = new StringBuilder();
        private boolean inThink;

        String feed(String piece) {
            buf.append(piece);
            StringBuilder out = new StringBuilder();
            while (true) {
                if (inThink) {
                    int end = buf.indexOf(CLOSE);
                    if (end < 0) {
                        // держим хвост, который может оказаться началом </think>
                        int keep = Math.min(buf.length(), CLOSE.length() - 1);
                        buf.delete(0, buf.length() - keep);
                        return out.toString();
                    }
                    buf.delete(0, end + CLOSE.length());
                    inThink = false;
                } else {
                    int start = buf.indexOf(OPEN);
                    if (start >= 0) {
                        out.append(buf, 0, start);
                        buf.delete(0, start + OPEN.length());
                        inThink = true;
                        continue;
                    }
                    int keep = partialPrefix(buf, OPEN);
                    out.append(buf, 0, buf.length() - keep);
                    buf.delete(0, buf.length() - keep);
                    return out.toString();
                }
            }
        }

        String flush() {
            String rest = inThink ? "" : buf.toString();
            buf.setLength(0);
            return rest;
        }

        /** Длина хвоста buf, который совпадает с началом tag. */
        private static int partialPrefix(CharSequence buf, String tag) {
            for (int k = Math.min(tag.length() - 1, buf.length()); k > 0; k--) {
                if (tag.startsWith(buf.subSequence(buf.length() - k, buf.length()).toString())) {
                    return k;
                }
            }
            return 0;
        }
    }

    /** Текст ответа или null, если его нет. */
    static String extractAnswer(String json) {
        Object root;
        try {
            root = Json.parse(json);
        } catch (Json.ParseException e) {
            return null;
        }
        if (!(root instanceof Map<?, ?> obj) || !(obj.get("choices") instanceof List<?> choices)
                || choices.isEmpty() || !(choices.get(0) instanceof Map<?, ?> choice)) {
            return null;
        }
        if (!(choice.get("message") instanceof Map<?, ?> msg) || !(msg.get("content") instanceof String content)) {
            return null;
        }
        String text = THINK.matcher(content).replaceAll("").strip();
        return text.isEmpty() ? null : text;
    }

    private static String errorMessage(String json) {
        try {
            if (Json.parse(json) instanceof Map<?, ?> o && o.get("error") instanceof Map<?, ?> e
                    && e.get("message") instanceof String s) {
                return s.length() > 300 ? s.substring(0, 300) : s;
            }
        } catch (RuntimeException ignored) {
            // не JSON
        }
        return "(без описания)";
    }

    private static String explainFatal(int code, String detail) {
        if (code == 401 || code == 403) {
            return "Провайдер ИИ не принял ключ (проверьте LLM_API_KEY и LLM_BASE_URL: ключ верный, не отозван и выдан именно этим провайдером).";
        }
        return "ИИ отклонил запрос: " + detail;
    }
}
