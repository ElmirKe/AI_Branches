import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import type { ChatTree, Message, Orientation, Theme } from "./types";
import { fetchTitle, streamReply, type ChatTurn } from "./lib/api";
import { detectList, itemHeadline } from "./lib/list";
import { shortTitle } from "./lib/title";
import { deleteChat, loadTrees, saveChat, saveMessages } from "./lib/db";
import { deleteChatImages, imageUrl, isDataUrl, MAX_IMAGES_PER_MESSAGE, uploadImage } from "./lib/images";
import { supabase } from "./lib/supabase";
import { tr } from "./lib/i18n";
import {
  buildIndex,
  buildMergeNode,
  isMergeNode,
  lineage,
  ROOT_BRANCH,
  sisters,
  truncate,
  uid,
  type TreeIndex,
} from "./lib/layout";

export interface MergeState {
  anchorId: string;
  selected: string[];
}

export interface State {
  trees: ChatTree[];
  currentTreeId: string;
  selectedId: string | null;
  theme: Theme;
  orientation: Orientation;
  branchMode: boolean;
  merge: MergeState | null;
  expanded: string[];
  /** чаты ещё загружаются из Supabase */
  loading: boolean;
}

type Action =
  | { type: "LOAD_DONE"; trees: ChatTree[] }
  | { type: "NEW_TREE" }
  | { type: "SELECT_TREE"; id: string }
  | { type: "SELECT_NODE"; id: string | null }
  | { type: "SET_THEME"; theme: Theme }
  | { type: "SET_ORIENTATION"; orientation: Orientation }
  | { type: "SET_TITLE"; treeId: string; title: string; ifCurrent: string }
  | { type: "SET_FAMILY_TITLE"; treeId: string; parentId: string; title: string }
  | { type: "SET_BRANCH_MODE"; on: boolean }
  | { type: "ADD_MESSAGES"; treeId: string; messages: Message[]; select?: string; title?: string }
  | { type: "RESOLVE_PENDING"; treeId: string; id: string; text: string; error?: boolean }
  | { type: "STREAM_TEXT"; treeId: string; id: string; text: string }
  | { type: "MERGE_START"; id: string }
  | { type: "MERGE_TOGGLE"; id: string }
  | { type: "MERGE_CONFIRM" }
  | { type: "MERGE_CANCEL" }
  | { type: "TOGGLE_EXPANDED"; id: string }
  | { type: "RENAME_TREE"; id: string; title: string }
  | { type: "DELETE_TREE"; id: string }
  | { type: "SET_IMAGES"; treeId: string; id: string; images: string[] };

const NEW_TITLE = "Новый чат";

/** Настройки вида запоминаются в этом браузере. */
function loadPref<T extends string>(key: string, allowed: T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    if (v && (allowed as string[]).includes(v)) return v as T;
  } catch {
    /* хранилище недоступно */
  }
  return fallback;
}
function savePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* не запомнится, но работать будет */
  }
}

/** Идентификатор чата — настоящий UUID, потому что таким его хранит Supabase. */
function newChatId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** Подпись сообщения: если она не менялась, повторно в базу его не отправляем. */
const msgSig = (m: Message) =>
  `${m.text}\u0000${m.branch}\u0000${m.parents.join(",")}\u0000${(m.images ?? []).filter((x) => !isDataUrl(x)).join(",")}\u0000${m.focus ?? ""}`;
const chatSig = (t: ChatTree) => JSON.stringify([t.title, t.familyTitles ?? {}]);

function updateTree(state: State, treeId: string, fn: (t: ChatTree) => ChatTree): State {
  return { ...state, trees: state.trees.map((t) => (t.id === treeId ? fn(t) : t)) };
}

function reducer(state: State, a: Action): State {
  switch (a.type) {
    case "LOAD_DONE": {
      // сверху всегда пустой новый чат, ниже загруженные
      const fresh = state.trees.filter((t) => t.messages.length === 0);
      return { ...state, loading: false, trees: [...fresh, ...a.trees], currentTreeId: (fresh[0] ?? state.trees[0]).id };
    }
    case "NEW_TREE": {
      const empty = state.trees.find((t) => t.messages.length === 0);
      if (empty) return { ...state, currentTreeId: empty.id, selectedId: null, merge: null, branchMode: false };
      const t: ChatTree = { id: newChatId(), title: NEW_TITLE, createdAt: Date.now(), messages: [] };
      return { ...state, trees: [t, ...state.trees], currentTreeId: t.id, selectedId: null, merge: null, branchMode: false };
    }
    case "SELECT_TREE":
      return { ...state, currentTreeId: a.id, selectedId: null, merge: null, branchMode: false };
    case "SELECT_NODE":
      return { ...state, selectedId: a.id, branchMode: false };
    case "SET_THEME":
      savePref("riven.theme", a.theme);
      return { ...state, theme: a.theme };
    case "SET_ORIENTATION":
      savePref("riven.orientation", a.orientation);
      return { ...state, orientation: a.orientation };
    case "SET_TITLE":
      // название по смыслу заменяет локальную выжимку, только если её не успели изменить
      return updateTree(state, a.treeId, (t) => (t.title === a.ifCurrent ? { ...t, title: a.title } : t));
    case "SET_FAMILY_TITLE":
      return updateTree(state, a.treeId, (t) => ({
        ...t,
        familyTitles: { ...t.familyTitles, [a.parentId]: a.title },
      }));
    case "SET_BRANCH_MODE":
      return { ...state, branchMode: a.on };
    case "ADD_MESSAGES": {
      const s = updateTree(state, a.treeId, (t) => ({
        ...t,
        title: a.title ?? t.title,
        messages: [...t.messages, ...a.messages],
      }));
      return { ...s, selectedId: a.select ?? s.selectedId, branchMode: false };
    }
    case "STREAM_TEXT":
      return updateTree(state, a.treeId, (t) => ({
        ...t,
        messages: t.messages.map((m) => (m.id === a.id && m.pending ? { ...m, text: a.text } : m)),
      }));
    case "RESOLVE_PENDING":
      return updateTree(state, a.treeId, (t) => ({
        ...t,
        messages: t.messages.map((m) =>
          m.id === a.id ? { ...m, text: a.text, pending: false, error: a.error } : m,
        ),
      }));
    case "MERGE_START":
      return { ...state, merge: { anchorId: a.id, selected: [] } };
    case "MERGE_TOGGLE": {
      if (!state.merge) return state;
      const sel = state.merge.selected.includes(a.id)
        ? state.merge.selected.filter((x) => x !== a.id)
        : [...state.merge.selected, a.id];
      return { ...state, merge: { ...state.merge, selected: sel } };
    }
    case "MERGE_CONFIRM": {
      if (!state.merge || state.merge.selected.length === 0) return state;
      const tree = state.trees.find((t) => t.id === state.currentTreeId);
      if (!tree) return state;
      const node = buildMergeNode(tree.messages, [state.merge.anchorId, ...state.merge.selected]);
      const s = updateTree(state, tree.id, (t) => ({ ...t, messages: [...t.messages, node] }));
      return { ...s, merge: null, selectedId: node.id, branchMode: false };
    }
    case "MERGE_CANCEL":
      return { ...state, merge: null };
    case "RENAME_TREE":
      return updateTree(state, a.id, (t) => ({ ...t, title: a.title }));
    case "DELETE_TREE": {
      const rest = state.trees.filter((t) => t.id !== a.id);
      const trees = rest.length > 0 ? rest : [{ id: newChatId(), title: NEW_TITLE, createdAt: Date.now(), messages: [] }];
      if (state.currentTreeId !== a.id) return { ...state, trees };
      // открываем пустой новый чат, если он есть, иначе первый в списке
      const next = trees.find((t) => t.messages.length === 0) ?? trees[0];
      return { ...state, trees, currentTreeId: next.id, selectedId: null, merge: null, branchMode: false };
    }
    case "SET_IMAGES":
      return updateTree(state, a.treeId, (t) => ({
        ...t,
        messages: t.messages.map((m) => (m.id === a.id ? { ...m, images: a.images } : m)),
      }));
    case "TOGGLE_EXPANDED":
      return {
        ...state,
        expanded: state.expanded.includes(a.id)
          ? state.expanded.filter((x) => x !== a.id)
          : [...state.expanded, a.id],
      };
  }
}

export interface Store {
  state: State;
  currentTree: ChatTree;
  index: TreeIndex;
  expandedSet: Set<string>;
  mergeCandidates: Set<string>;
  newTree: () => void;
  selectTree: (id: string) => void;
  selectNode: (id: string | null) => void;
  setTheme: (t: Theme) => void;
  setOrientation: (o: Orientation) => void;
  setBranchMode: (on: boolean) => void;
  sendMessage: (text: string, images?: string[]) => void;
  renameTree: (id: string, title: string) => void;
  deleteTree: (id: string) => void;
  decompose: (id: string) => void;
  mergeStart: (id: string) => void;
  mergeToggle: (id: string) => void;
  mergeConfirm: () => void;
  mergeCancel: () => void;
  toggleExpanded: (id: string) => void;
  /** вошедший пользователь (null — сайт без Supabase) */
  user: AuthUser | null;
  signOut: () => void;
  /** состояние сохранения в Supabase */
  syncStatus: "idle" | "saving" | "error";
}

export interface AuthUser {
  id: string;
  email: string;
}

const StoreContext = createContext<Store | null>(null);

function initialState(user: AuthUser | null): State {
  // приложение всегда начинается с пустого нового чата
  const first: ChatTree = { id: newChatId(), title: NEW_TITLE, createdAt: Date.now(), messages: [] };
  return {
    trees: [first],
    currentTreeId: first.id,
    selectedId: null,
    theme: loadPref("riven.theme", ["light", "dark"], "dark"),
    orientation: loadPref("riven.orientation", ["horizontal", "vertical"], "horizontal"),
    branchMode: false,
    merge: null,
    expanded: [],
    loading: user !== null,
  };
}

export function StoreProvider({ children, user = null }: { children: ReactNode; user?: AuthUser | null }) {
  const [state, dispatch] = useReducer(reducer, user, initialState);
  const [syncStatus, setSyncStatus] = useState<"idle" | "saving" | "error">("idle");
  const [retryTick, setRetryTick] = useState(0);
  const synced = useRef(new Map<string, string>()); // что уже лежит в базе
  const queue = useRef<Promise<void>>(Promise.resolve());
  const inFlight = useRef(0);

  // загрузка чатов пользователя при входе
  useEffect(() => {
    if (!user) return;
    let alive = true;
    loadTrees().then(
      (trees) => {
        if (!alive) return;
        const loaded = trees.map((t) => ({
          ...t,
          // сообщения об ошибке ИИ хранятся с префиксом «⚠ » — возвращаем им флаг, чтобы они не попадали в контекст
          messages: t.messages.map((m) => (m.role === "assistant" && m.text.startsWith("⚠ ") ? { ...m, error: true } : m)),
        }));
        for (const t of loaded) {
          synced.current.set(`c:${t.id}`, chatSig(t));
          synced.current.set(`ok:${t.id}`, "1");
          for (const m of t.messages) synced.current.set(`m:${t.id}:${m.id}`, msgSig(m));
        }
        dispatch({ type: "LOAD_DONE", trees: loaded });
      },
      () => {
        if (!alive) return;
        setSyncStatus("error");
        dispatch({ type: "LOAD_DONE", trees: [] });
      },
    );
    return () => {
      alive = false;
    };
  }, [user]);

  // автосохранение: в базу уходит только то, что изменилось (ответ ИИ — когда он дописан)
  useEffect(() => {
    if (!user || state.loading) return;
    const jobs: Array<{ tree: ChatTree; chat: boolean; msgs: Message[] }> = [];
    for (const tree of state.trees) {
      if (tree.messages.length === 0) continue;
      const chat = synced.current.get(`c:${tree.id}`) !== chatSig(tree);
      const msgs = tree.messages.filter((m) => !m.pending && synced.current.get(`m:${tree.id}:${m.id}`) !== msgSig(m));
      if (chat || msgs.length > 0) jobs.push({ tree, chat, msgs });
    }
    if (jobs.length === 0) return;
    for (const j of jobs) {
      if (j.chat) synced.current.set(`c:${j.tree.id}`, chatSig(j.tree));
      for (const m of j.msgs) synced.current.set(`m:${j.tree.id}:${m.id}`, msgSig(m));
    }
    inFlight.current += 1;
    setSyncStatus("saving");
    queue.current = queue.current.then(async () => {
      try {
        for (const j of jobs) {
          if (j.chat || !synced.current.has(`ok:${j.tree.id}`)) await saveChat(j.tree);
          synced.current.set(`ok:${j.tree.id}`, "1");
          await saveMessages(j.tree.id, j.msgs);
        }
        inFlight.current -= 1;
        if (inFlight.current === 0) setSyncStatus((s) => (s === "saving" ? "idle" : s));
      } catch (e) {
        console.error("[supabase] не удалось сохранить:", e);
        // снимаем отметки, чтобы повторить попытку
        for (const j of jobs) {
          synced.current.delete(`c:${j.tree.id}`);
          for (const m of j.msgs) synced.current.delete(`m:${j.tree.id}:${m.id}`);
        }
        inFlight.current -= 1;
        setSyncStatus("error");
      }
    });
  }, [state.trees, state.loading, user, retryTick]);

  // при ошибке сохранения пробуем снова через несколько секунд
  useEffect(() => {
    if (syncStatus !== "error" || !user) return;
    const t = setTimeout(() => setRetryTick((n) => n + 1), 5000);
    return () => clearTimeout(t);
  }, [syncStatus, user]);

  const currentTree = state.trees.find((t) => t.id === state.currentTreeId) ?? state.trees[0];
  const index = useMemo(() => buildIndex(currentTree.messages), [currentTree.messages]);
  const expandedSet = useMemo(() => new Set(state.expanded), [state.expanded]);
  const mergeCandidates = useMemo(
    () => new Set(state.merge ? sisters(state.merge.anchorId, index).map((m) => m.id) : []),
    [state.merge, index],
  );

  // Названия семей по смыслу: как только у сообщения появилось 2+ ответвления, просим ИИ
  // придумать общее название. Пока оно не пришло, на плашке стоит локальная выжимка.
  const requestedFamilies = useRef(new Set<string>());
  useEffect(() => {
    for (const tree of state.trees) {
      if (tree.messages.length === 0) continue;
      const idx = buildIndex(tree.messages);
      for (const m of tree.messages) {
        if (m.pending || m.text.trim() === "" || isMergeNode(m)) continue;
        const key = `${tree.id}:${m.id}`;
        if (requestedFamilies.current.has(key) || tree.familyTitles?.[m.id]) continue;
        const kids = (idx.structChildren.get(m.id) ?? []).filter((k) => !idx.consumed.has(k.id));
        const cont = kids.find((k) => k.branch === m.branch && !isMergeNode(k));
        const forks = kids.filter((k) => k !== cont);
        if (forks.length < 2) continue;
        requestedFamilies.current.add(key);
        const texts = [m.text.slice(0, 1200), ...forks.slice(0, 7).map((f) => f.text.slice(0, 200))].filter(
          (t) => t.trim() !== "",
        );
        fetchTitle("family", texts).then((t) => {
          if (t) dispatch({ type: "SET_FAMILY_TITLE", treeId: tree.id, parentId: m.id, title: t });
        });
      }
    }
  }, [state.trees]);

  /**
   * Запросить ответ ИИ для пустого сообщения reply: текст появляется по мере генерации.
   * line — путь от первого сообщения до вопроса включительно.
   */
  const runReply = useCallback((treeId: string, line: Message[], replyId: string): Promise<boolean> => {
    let latest = "";
    let frame = 0;
    let lastFlush = 0;
    // на телефоне перерисовываем реже: markdown всего ответа — недешёвая операция
    const minGap = window.matchMedia?.("(max-width: 900px), (hover: none)").matches ? 120 : 50;
    const flush = () => {
      frame = 0;
      lastFlush = performance.now();
      dispatch({ type: "STREAM_TEXT", treeId, id: replyId, text: latest });
    };
    const ctx = line.filter((m) => !m.pending && !m.error && (m.text.trim() !== "" || (m.images?.length ?? 0) > 0));
    return buildContext(ctx)
      .then((context) =>
        streamReply(context, (text) => {
          latest = text;
          // не чаще раза в кадр: иначе длинный ответ тормозит на телефоне
          if (frame) return;
          const wait = Math.max(0, minGap - (performance.now() - lastFlush));
          frame = window.setTimeout(() => window.requestAnimationFrame(flush), wait);
        }),
      )
      .then(
        (text) => {
          if (frame) window.clearTimeout(frame);
          frame = -1; // поздний кадр уже ничего не перепишет
          dispatch({ type: "RESOLVE_PENDING", treeId, id: replyId, text });
          return true;
        },
        (e: unknown) => {
          if (frame) window.clearTimeout(frame);
          frame = -1;
          dispatch({
            type: "RESOLVE_PENDING",
            treeId,
            id: replyId,
            text: "⚠ " + (e instanceof Error && e.message ? e.message : tr().errReply),
            error: true,
          });
          return false;
        },
      );
  }, []);

  const sendMessage = useCallback(
    (text: string, images: string[] = []) => {
      const trimmed = text.trim();
      const imgs = images.slice(0, MAX_IMAGES_PER_MESSAGE);
      if (!trimmed && imgs.length === 0) return;
      const treeId = currentTree.id;
      let userMsg: Message;
      let title: string | undefined;
      let history: Message[] = []; // родословная: что ИИ уже «знает» на этом пути
      if (currentTree.messages.length === 0) {
        userMsg = { id: uid(), parents: [], role: "user", branch: ROOT_BRANCH, text: trimmed };
        title = shortTitle(trimmed || tr().imageMsg, 4); // сразу — локальная выжимка, ниже её заменит название от ИИ
      } else {
        const parent = state.selectedId ? index.byId.get(state.selectedId) : undefined;
        if (!parent || parent.pending) return; // ответ ещё печатается — ждём
        history = lineage(parent.id, index.byId);
        // если точка уже продолжена той же веткой — новое сообщение становится ответвлением
        const hasCont = (index.structChildren.get(parent.id) ?? []).some(
          (k) => k.branch === parent.branch && !isMergeNode(k),
        );
        const fork = state.branchMode || hasCont;
        userMsg = {
          id: uid(),
          parents: [parent.id],
          role: "user",
          branch: fork ? truncate(trimmed || tr().imageMsg, 28) : parent.branch,
          text: trimmed,
        };
      }
      if (imgs.length > 0) userMsg.images = imgs;
      const reply: Message = {
        id: uid(),
        parents: [userMsg.id],
        role: "assistant",
        branch: userMsg.branch,
        text: "",
        pending: true,
      };
      dispatch({ type: "ADD_MESSAGES", treeId, messages: [userMsg, reply], select: reply.id, title });
      // картинки загружаем в хранилище; пока грузятся, в сообщении остаются data:URL
      if (imgs.length > 0 && user && supabase) {
        const msgId = userMsg.id;
        Promise.all(imgs.map((d) => uploadImage(user.id, treeId, d))).then(
          (paths) => dispatch({ type: "SET_IMAGES", treeId, id: msgId, images: paths }),
          (e) => console.error("[storage] картинка не загрузилась:", e),
        );
      }
      if (title && trimmed) {
        // название чата — выжимка смысла первого сообщения (до 4 слов), а не его копия
        fetchTitle("chat", [trimmed]).then((t) => {
          if (t) dispatch({ type: "SET_TITLE", treeId, title: t, ifCurrent: title });
        });
      }

      // ИИ получает только путь от корня до этого вопроса — соседних веток в нём нет
      void runReply(treeId, [...history, userMsg], reply.id);
    },
    [currentTree, index, state.selectedId, state.branchMode, user, runReply],
  );

  const deleteTree = useCallback(
    (id: string) => {
      const wasSaved = synced.current.has(`ok:${id}`);
      dispatch({ type: "DELETE_TREE", id });
      for (const key of [...synced.current.keys()]) if (key.includes(id)) synced.current.delete(key);
      if (!user || !wasSaved) return;
      // в очередь после возможного сохранения этого чата, чтобы оно не «воскресило» его
      queue.current = queue.current.then(async () => {
        try {
          await deleteChat(id);
          await deleteChatImages(user.id, id).catch(() => undefined);
        } catch (e) {
          console.error("[supabase] не удалось удалить чат:", e);
          setSyncStatus("error");
        }
      });
    },
    [user],
  );

  const decompose = useCallback(
    (id: string) => {
      const m = index.byId.get(id);
      if (!m) return;
      const items = detectList(m.text);
      if (items.length < 2) return;
      const treeId = currentTree.id;
      const history = lineage(id, index.byId);
      // каждый пункт — новая ветка: сайт сам задаёт вопрос по пункту, ИИ сразу отвечает
      const pairs = items.map((item, i) => {
        const head = itemHeadline(item);
        const question: Message = {
          id: uid(),
          parents: [id],
          role: "user",
          branch: truncate(head, 32),
          text: tr().splitQuestion(i + 1, head),
          focus: item,
        };
        const reply: Message = { id: uid(), parents: [question.id], role: "assistant", branch: question.branch, text: "", pending: true };
        return { question, reply };
      });
      dispatch({ type: "ADD_MESSAGES", treeId, messages: pairs.flatMap((p) => [p.question, p.reply]) });
      // ответы по очереди: так не упираемся в лимит запросов бесплатного ИИ
      void (async () => {
        for (const { question, reply } of pairs) {
          const ok = await runReply(treeId, [...history, question], reply.id);
          await new Promise((r) => window.setTimeout(r, ok ? 600 : 3000));
        }
      })();
    },
    [index, currentTree.id, runReply],
  );

  const value: Store = {
    state,
    currentTree,
    index,
    expandedSet,
    mergeCandidates,
    newTree: () => dispatch({ type: "NEW_TREE" }),
    selectTree: (id) => dispatch({ type: "SELECT_TREE", id }),
    selectNode: (id) => dispatch({ type: "SELECT_NODE", id }),
    setTheme: (theme) => dispatch({ type: "SET_THEME", theme }),
    setOrientation: (orientation) => dispatch({ type: "SET_ORIENTATION", orientation }),
    setBranchMode: (on) => dispatch({ type: "SET_BRANCH_MODE", on }),
    sendMessage,
    renameTree: (id, title) => {
      const t = title.trim().slice(0, 80);
      if (t) dispatch({ type: "RENAME_TREE", id, title: t });
    },
    deleteTree,
    decompose,
    mergeStart: (id) => dispatch({ type: "MERGE_START", id }),
    mergeToggle: (id) => dispatch({ type: "MERGE_TOGGLE", id }),
    mergeConfirm: () => dispatch({ type: "MERGE_CONFIRM" }),
    mergeCancel: () => dispatch({ type: "MERGE_CANCEL" }),
    toggleExpanded: (id) => dispatch({ type: "TOGGLE_EXPANDED", id }),
    user,
    signOut: () => {
      void supabase?.auth.signOut();
    },
    syncStatus,
  };

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

/**
 * Сообщения для ИИ. Модель-зрение принимает не больше 3 картинок за раз, поэтому
 * берём последние три, а у более ранних сообщений картинки заменяем пометкой.
 */
async function buildContext(line: Message[]): Promise<ChatTurn[]> {
  let left = MAX_IMAGES_PER_MESSAGE;
  const out: ChatTurn[] = [];
  for (let i = line.length - 1; i >= 0; i--) {
    const m = line[i];
    const turn: ChatTurn = { role: m.role, content: m.text };
    if (m.focus) turn.focus = m.focus;
    const imgs = m.role === "user" ? (m.images ?? []) : [];
    if (imgs.length > 0) {
      const keep = imgs.slice(Math.max(0, imgs.length - left));
      left -= keep.length;
      const urls = (await Promise.all(keep.map(imageUrl))).filter((u): u is string => !!u);
      if (urls.length > 0) turn.images = urls;
      if (urls.length < imgs.length) turn.content = (m.text ? m.text + "\n" : "") + tr().imageNote;
    }
    out.unshift(turn);
  }
  return out;
}

export function useStore(): Store {
  const s = useContext(StoreContext);
  if (!s) throw new Error("useStore outside StoreProvider");
  return s;
}
