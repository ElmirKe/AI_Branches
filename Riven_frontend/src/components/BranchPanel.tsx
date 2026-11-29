import React, { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useStore } from "../store";
import { isMergeNode, lineage, sisters } from "../lib/layout";
import { displayBranch, useLang, useT } from "../lib/i18n";
import { IconBranch, IconMerge, IconSend } from "./Icons";
import { AttachButton, AttachPreview, MessageImages, useAttachments } from "./Attachments";
import { Markdown } from "./Markdown";

export function BranchPanel() {
  const { state, index, selectNode, setBranchMode, sendMessage, mergeStart } = useStore();
  const [text, setText] = useState("");
  const t = useT();
  const lang = useLang();
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const selected = state.selectedId ? index.byId.get(state.selectedId) : undefined;
  const line = selected ? lineage(selected.id, index.byId) : [];
  const n = line.length;

  const att = useAttachments();
  const width = usePanelWidth();

  // Как в обычных чатах: вопрос встаёт наверх, а ответ печатается под ним.
  // Пока ответ растёт, экран не прыгает вниз — читать можно с начала.
  // Снизу временный отступ, чтобы вопрос мог подняться наверх даже при коротком ответе.
  const spacerRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef(-1);
  const lastText = line.length > 0 ? line[line.length - 1].text : "";
  const fitSpacer = () => {
    const el = listRef.current;
    const sp = spacerRef.current;
    if (!el || !sp || anchorRef.current < 0) return;
    sp.style.height = "0px";
    const below = el.scrollHeight - anchorRef.current;
    sp.style.height = Math.max(0, el.clientHeight - below) + "px";
  };
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const questions = el.querySelectorAll<HTMLElement>(".msg.from-user");
    const last = questions[questions.length - 1];
    anchorRef.current = last ? Math.max(0, last.offsetTop - el.offsetTop - 12) : -1;
    fitSpacer();
    el.scrollTop = anchorRef.current >= 0 ? anchorRef.current : el.scrollHeight;
  }, [state.selectedId, n]);
  useLayoutEffect(() => {
    // ответ дописывается: отступ уменьшается, прокрутка остаётся на месте
    const el = listRef.current;
    if (!el) return;
    const top = el.scrollTop;
    fitSpacer();
    el.scrollTop = top;
  }, [lastText]);

  if (!selected) return null;

  const sis = sisters(selected.id, index);
  const consumed = index.consumed.has(selected.id);
  const merging = state.merge !== null;
  // точка уже продолжена той же веткой — новое сообщение станет ответвлением автоматически
  const forcedBranch = (index.structChildren.get(selected.id) ?? []).some(
    (k) => k.branch === selected.branch && !isMergeNode(k),
  );
  const branchOn = state.branchMode || forcedBranch;
  const canSend = (text.trim().length > 0 || att.images.length > 0) && !att.busy && !merging && !selected.pending;

  const submit = () => {
    if (!canSend) return;
    sendMessage(text, att.images);
    setText("");
    att.clear();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <aside className="panel" style={width.style}>
      <div
        className="panel-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label={t.resizePanel}
        title={t.resizePanel}
        onPointerDown={width.onPointerDown}
        onDoubleClick={width.reset}
      />
      <div className="panel-head">
        <h2 title={displayBranch(selected.branch, lang)}>{displayBranch(selected.branch, lang)}</h2>
        <button className="icon-btn panel-close" aria-label={t.close} onClick={() => selectNode(null)}>
          <span className="close-x">×</span>
          <span className="back-label">← {t.backToTree}</span>
        </button>
      </div>

      <div className="panel-msgs" ref={listRef}>
        {line.map((m) => {
          const merge = isMergeNode(m);
          return (
            <div key={m.id} className={"msg" + (merge ? " merge" : "") + (m.role === "user" ? " from-user" : " from-ai")}>
              <span className="caption">{merge ? t.merge : m.role === "user" ? t.you : t.assistant}</span>
              <MessageImages images={m.images} />
              {(m.pending || m.text) && <div className="msg-text">{m.pending && !m.text ? <span className="typing" aria-label={t.typing}><i /><i /><i /></span> : m.pending ? <div className="streaming"><Markdown text={m.text} /></div> : m.role === "assistant" ? <Markdown text={m.text} /> : <span className="plain">{m.text}</span>}</div>}
            </div>
          );
        })}
        <div className="caption panel-hint">
          {t.modelSees(n)}
        </div>
        <div ref={spacerRef} className="panel-spacer" aria-hidden="true" />
      </div>

      <div className="panel-tools">
        <button
          className={"btn" + (branchOn ? " active" : "")}
          disabled={merging}
          title={forcedBranch ? t.forcedTitle : undefined}
          onClick={() => {
            // у продолжённой точки любое новое сообщение и так станет веткой: просто переводим фокус в поле
            if (forcedBranch) inputRef.current?.focus();
            else setBranchMode(!state.branchMode);
          }}
        >
          <IconBranch size={15} /> {t.branch}
        </button>
        {sis.length > 0 && !consumed && (
          <button className="btn" disabled={merging} onClick={() => mergeStart(selected.id)}>
            <IconMerge size={15} /> {t.combine}
          </button>
        )}
      </div>

      <div className="composer">
        {branchOn && (
          <div className="caption composer-note">
            {forcedBranch ? t.forcedNote : t.newBranchNote}
          </div>
        )}
        <textarea
          ref={inputRef}
          value={text}
          disabled={merging}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={att.onPaste}
          placeholder={branchOn ? t.branchPlaceholder : t.continuePlaceholder}
        />
        <AttachPreview images={att.images} onRemove={att.remove} error={att.error} pending={att.pending} />
        <div className="composer-actions">
          <AttachButton onFiles={(f) => void att.add(f)} disabled={merging} />
          <button className="btn btn-primary" disabled={!canSend} onClick={submit}>
            {branchOn ? t.branchSend : t.send} <IconSend size={15} />
          </button>
        </div>
      </div>
    </aside>
  );
}

const WIDTH_KEY = "riven.panelWidth";
const DEFAULT_WIDTH = 440;
const MIN_WIDTH = 340;

function clampWidth(w: number) {
  // дерево слева должно оставаться видимым
  const max = Math.max(MIN_WIDTH, Math.min(1100, window.innerWidth - 420));
  return Math.round(Math.min(max, Math.max(MIN_WIDTH, w)));
}

/** Ширина панели: тянется за левый край, запоминается в браузере, двойной клик — по умолчанию. */
function usePanelWidth() {
  const [w, setW] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(WIDTH_KEY));
      return saved > 0 ? clampWidth(saved) : DEFAULT_WIDTH;
    } catch {
      return DEFAULT_WIDTH;
    }
  });
  const save = (v: number) => {
    try {
      localStorage.setItem(WIDTH_KEY, String(v));
    } catch {
      /* не запомнится */
    }
  };
  useEffect(() => {
    const onResize = () => setW((v) => clampWidth(v));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const startX = e.clientX;
    const startW = w;
    let last = startW;
    document.body.classList.add("resizing");
    const move = (ev: PointerEvent) => {
      last = clampWidth(startW + (startX - ev.clientX));
      setW(last);
    };
    const up = () => {
      document.body.classList.remove("resizing");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      save(last);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return {
    style: { "--panel-w": `${w}px` } as React.CSSProperties,
    onPointerDown,
    reset: () => {
      setW(DEFAULT_WIDTH);
      save(DEFAULT_WIDTH);
    },
  };
}
