import { getLang, tr } from "./i18n";

const DEFAULT_REPLY =
  "Начните с трёх вещей: кто ваш первый пользователь, какую единственную проблему вы решаете, и как вы поймёте, что решение сработало.";

const PLAN_REPLY = [
  "Вот план из четырёх шагов:",
  "1. Определить проблему и аудиторию",
  "2. Собрать минимальную версию продукта",
  "3. Найти первых пользователей",
  "4. Собрать обратную связь и решить, что дальше",
].join("\n");

const PLAN_WORDS = ["план", "шаги", "этапы", "варианты", "разбей"];

/** Заглушка ИИ: один и тот же ответ, кроме просьб о плане/шагах. */
export function generateReply(userText: string): string {
  const t = userText.toLowerCase();
  return PLAN_WORDS.some((w) => t.includes(w)) ? PLAN_REPLY : DEFAULT_REPLY;
}

/** Имитация сетевой задержки 500–1000 мс. */
export function replyDelay(): number {
  return 500 + Math.random() * 500;
}

// ---------- связь с backend ----------

/** Одно сообщение родословной в том виде, в каком его ждёт сервер. */
export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
  /** ссылки на картинки (data:URL или временная https-ссылка) */
  images?: string[];
  /** пункт плана, которому посвящена ветка (кнопка «Разложить») */
  focus?: string;
}

/**
 * Адрес backend. Задаётся в Riven_frontend/.env.local: VITE_API_URL=http://localhost:8080
 * Если не задан — работает заглушка выше (удобно для демо без сервера).
 */
const API_URL = (import.meta.env.VITE_API_URL ?? "").trim().replace(/\/+$/, "");

const REQUEST_TIMEOUT_MS = 60_000;

export const usesRealBackend = API_URL !== "";

export class ReplyError extends Error {}

/**
 * Получить ответ ИИ на последнее сообщение.
 * `context` — ТОЛЬКО родословная ветки (от корня до вопроса), последнее сообщение — от пользователя.
 * Бросает ReplyError с текстом, который можно показать пользователю.
 */
export async function fetchReply(context: ChatTurn[]): Promise<string> {
  if (!usesRealBackend) {
    await new Promise((resolve) => window.setTimeout(resolve, replyDelay()));
    return generateReply(context[context.length - 1]?.content ?? "");
  }

  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    let res: Response;
    try {
      res = await fetch(`${API_URL}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: context, lang: getLang() }),
        signal: ctrl.signal,
      });
    } catch (e) {
      // подробности для разработчиков — в консоли браузера (F12), пользователю — простой текст
      console.error(`[api] нет связи с ${API_URL} (проверьте, что сервер запущен и сайт есть в ALLOWED_ORIGINS):`, e);
      throw new ReplyError(
        ctrl.signal.aborted
          ? tr().errTimeout
          : tr().errConnect(API_URL),
      );
    }

    let data: { answer?: unknown; error?: unknown } | null = null;
    try {
      data = await res.json();
    } catch {
      /* тело не JSON — обработаем ниже */
    }
    if (!res.ok) {
      throw new ReplyError(typeof data?.error === "string" ? data.error : tr().errStatus(res.status));
    }
    if (typeof data?.answer !== "string" || data.answer.trim() === "") {
      throw new ReplyError(tr().errEmpty);
    }
    return data.answer;
  } finally {
    window.clearTimeout(timer);
  }
}

/** Сколько ждать, пока ИИ начнёт отвечать или пришлёт следующий кусок. */
const STREAM_IDLE_MS = 60_000;
let streamUnsupported = false;

/**
 * Ответ ИИ кусочками: onText получает весь уже напечатанный текст.
 * Если сервер старый (нет /api/chat/stream), тихо берём обычный ответ целиком.
 */
export async function streamReply(context: ChatTurn[], onText: (text: string) => void): Promise<string> {
  if (!usesRealBackend) {
    const full = await fetchReply(context);
    // показываем «печать» и без сервера, чтобы интерфейс вёл себя одинаково
    for (let i = 1; i <= 12; i++) {
      onText(full.slice(0, Math.ceil((full.length * i) / 12)));
      await new Promise((r) => window.setTimeout(r, 25));
    }
    return full;
  }
  if (streamUnsupported) {
    const full = await fetchReply(context);
    onText(full);
    return full;
  }

  const ctrl = new AbortController();
  let timer = window.setTimeout(() => ctrl.abort(), STREAM_IDLE_MS);
  const touch = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => ctrl.abort(), STREAM_IDLE_MS);
  };
  let text = "";
  try {
    let res: Response;
    try {
      res = await fetch(`${API_URL}/api/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: context, lang: getLang() }),
        signal: ctrl.signal,
      });
    } catch (e) {
      console.error(`[api] нет связи с ${API_URL} (проверьте, что сервер запущен и сайт есть в ALLOWED_ORIGINS):`, e);
      throw new ReplyError(ctrl.signal.aborted ? tr().errTimeout : tr().errConnect(API_URL));
    }
    if (res.status === 404 || res.status === 405) {
      streamUnsupported = true;
      window.clearTimeout(timer);
      const full = await fetchReply(context);
      onText(full);
      return full;
    }
    if (!res.ok || !res.body) {
      let msg = tr().errStatus(res.status);
      try {
        const data = await res.json();
        if (typeof data?.error === "string") msg = data.error;
      } catch {
        /* не JSON */
      }
      throw new ReplyError(msg);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch {
        throw new ReplyError(ctrl.signal.aborted ? tr().errTimeout : tr().errConnect(API_URL));
      }
      if (chunk.done) break;
      touch();
      buf += decoder.decode(chunk.value, { stream: true });
      let cut: number;
      while ((cut = buf.indexOf("\n\n")) >= 0) {
        const event = buf.slice(0, cut);
        buf = buf.slice(cut + 2);
        for (const line of event.split("\n")) {
          if (!line.startsWith("data:")) continue;
          let data: { delta?: unknown; done?: unknown; error?: unknown };
          try {
            data = JSON.parse(line.slice(5));
          } catch {
            continue;
          }
          if (typeof data.error === "string") {
            // часть ответа уже есть — оставляем её и дописываем пометку
            if (text) return text + "\n\n⚠ " + data.error;
            throw new ReplyError(data.error);
          }
          if (typeof data.delta === "string") {
            text += data.delta;
            onText(text);
          }
        }
      }
    }
    if (text.trim() === "") throw new ReplyError(tr().errEmpty);
    return text;
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Короткое название по смыслу (чат — до 4 слов, семья — до 3).
 * Возвращает null, если сервера нет или он не ответил — тогда остаётся локальная выжимка.
 */
export async function fetchTitle(kind: "chat" | "family", texts: string[]): Promise<string | null> {
  if (!usesRealBackend || texts.length === 0) return null;
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 45_000);
  try {
    const res = await fetch(`${API_URL}/api/title`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, texts, lang: getLang() }),
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const data: { title?: unknown } = await res.json();
    return typeof data.title === "string" && data.title.trim() ? data.title.trim().slice(0, 60) : null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

