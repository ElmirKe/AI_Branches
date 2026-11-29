import React, { memo, useState, type ReactNode } from "react";
import { useT } from "../lib/i18n";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";

/** Модели часто пишут формулы как \( ... \) и \[ ... \] — приводим к $...$ и $$...$$. */
function normalizeMath(text: string): string {
  return text
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, m) => `\n$$\n${m.trim()}\n$$\n`)
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, m) => `$${m.trim()}$`)
    // $$...$$ в одну строку remark считает строчной формулой — выносим в отдельный блок
    .replace(/\$\$([^\n$]+?)\$\$/g, (_, m) => `\n$$\n${m.trim()}\n$$\n`);
}

/** Markdown + формулы LaTeX. Ссылки открываются в новой вкладке, сырой HTML не допускается. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { strict: "ignore", throwOnError: false }]]}
        components={{
          a: ({ node: _n, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
          // широкая таблица прокручивается вбок, а не ломает колонку
          table: ({ node: _n, ...props }) => (
            <div className="table-wrap">
              <table {...props} />
            </div>
          ),
          pre: ({ node: _n, children }) => <CodeBlock>{children}</CodeBlock>,
        }}
      >
        {normalizeMath(text)}
      </ReactMarkdown>
    </div>
  );
});

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (node && typeof node === "object" && "props" in node) {
    return textOf((node as { props: { children?: ReactNode } }).props.children);
  }
  return "";
}

/** Блок кода: подпись языка и кнопка «Копировать». */
function CodeBlock({ children }: { children: ReactNode }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const child = Array.isArray(children) ? children[0] : children;
  const cls =
    child && typeof child === "object" && "props" in child
      ? String((child as { props: { className?: string } }).props.className ?? "")
      : "";
  const lang = /language-([\w+#.-]+)/.exec(cls)?.[1] ?? "";
  const copy = (e: React.MouseEvent) => {
    e.stopPropagation();
    void navigator.clipboard?.writeText(textOf(children).replace(/\n$/, "")).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <div className="code-block">
      <div className="code-head">
        <span>{lang || t.code}</span>
        <button type="button" onClick={copy}>
          {copied ? t.copied : t.copy}
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  );
}
