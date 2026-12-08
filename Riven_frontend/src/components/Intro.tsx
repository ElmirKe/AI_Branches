import { useEffect, useState, type CSSProperties } from "react";

/**
 * Заставка при самом первом заходе на сайт.
 * Фон «рисуется»: дуга с бегущей искрой, круги и свечение собираются в ту же картинку,
 * что лежит под сайтом. Знак-дерево вырастает, появляются вордмарк и слоган,
 * и заставка растворяется — под ней уже тот же фон, шва не видно.
 * Показывается один раз на браузер; клик или любая клавиша — пропустить.
 */

const SEEN_KEY = "riven.introSeen";
const TOTAL_MS = 3400;
const SKIP_MS = 300;

function shouldShow(): boolean {
  try {
    if (localStorage.getItem(SEEN_KEY)) return false;
    localStorage.setItem(SEEN_KEY, "1"); // сразу: перезагрузка посреди заставки её не повторит
  } catch {
    return false; // без хранилища не сможем запомнить — лучше не показывать вовсе
  }
  // тем, кто просит меньше движения, заставку не показываем
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
  return true;
}

function savedTheme(): "dark" | "light" {
  try {
    return localStorage.getItem("riven.theme") === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

/** Круг рисуется от точки angle (в градусах) по часовой стрелке. */
function ring(cx: number, cy: number, r: number, angle: number) {
  const len = Math.ceil(2 * Math.PI * r);
  return {
    cx,
    cy,
    r,
    transform: `rotate(${angle} ${cx} ${cy})`,
    style: { "--len": len } as CSSProperties,
  };
}

const ARC = "M690 0C640 120 520 170 380 205C210 250 70 340 0 500";

export function Intro() {
  const [show] = useState(shouldShow);
  const [phase, setPhase] = useState<"play" | "skip" | "done">(show ? "play" : "done");
  const [theme] = useState(savedTheme);

  useEffect(() => {
    if (phase === "done") return;
    const ms = phase === "skip" ? SKIP_MS : TOTAL_MS;
    const timer = window.setTimeout(() => setPhase("done"), ms);
    return () => window.clearTimeout(timer);
  }, [phase]);

  useEffect(() => {
    if (phase !== "play") return;
    const skip = () => setPhase("skip");
    window.addEventListener("keydown", skip);
    return () => window.removeEventListener("keydown", skip);
  }, [phase]);

  if (phase === "done") return null;

  return (
    <div
      className={`intro theme-${theme}${phase === "skip" ? " intro-skip" : ""}`}
      onPointerDown={() => setPhase("skip")}
      aria-hidden
    >
      <div className="intro-photo" />
      <svg className="intro-bg" viewBox="0 0 1672 941" preserveAspectRatio="xMidYMid slice">
        <defs>
          <radialGradient id="ig-blue">
            <stop offset="0" stopColor="var(--intro-glow-a)" stopOpacity=".55" />
            <stop offset="1" stopColor="var(--intro-glow-a)" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="ig-violet">
            <stop offset="0" stopColor="var(--intro-glow-b)" stopOpacity=".35" />
            <stop offset="1" stopColor="var(--intro-glow-b)" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="ig-arc" x1="1" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--intro-line)" stopOpacity="0" />
            <stop offset=".22" stopColor="var(--intro-line)" stopOpacity=".95" />
            <stop offset=".6" stopColor="var(--intro-line)" stopOpacity=".35" />
            <stop offset="1" stopColor="var(--intro-line)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="ig-corner" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="var(--intro-corner-a)" />
            <stop offset="1" stopColor="var(--intro-corner-b)" />
          </linearGradient>
          <linearGradient id="ig-r1" x1="0" y1=".5" x2="1" y2=".5">
            <stop offset="0" stopColor="var(--intro-violet)" stopOpacity=".95" />
            <stop offset=".45" stopColor="var(--intro-violet)" stopOpacity=".2" />
            <stop offset="1" stopColor="var(--intro-violet)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="ig-r2" x1=".2" y1="0" x2=".8" y2="1">
            <stop offset="0" stopColor="var(--intro-line)" stopOpacity=".5" />
            <stop offset=".5" stopColor="var(--intro-line)" stopOpacity=".08" />
            <stop offset="1" stopColor="var(--intro-line)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="ig-faint" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="var(--intro-line)" stopOpacity=".22" />
            <stop offset="1" stopColor="var(--intro-line)" stopOpacity=".03" />
          </linearGradient>
        </defs>

        {/* свечение в углах разгорается */}
        <ellipse className="i-glow i-glow-a" cx="-40" cy="1000" rx="760" ry="520" fill="url(#ig-blue)" />
        <ellipse className="i-glow i-glow-b" cx="1720" cy="760" rx="480" ry="520" fill="url(#ig-violet)" />

        {/* тёмный «лепесток» в левом верхнем углу и его светящаяся кромка */}
        <path className="i-corner" d={`${ARC.replace("M690 0", "M0 0H690")}Z`} fill="url(#ig-corner)" />
        <path className="i-draw i-arc-glow" d={ARC} pathLength={1} fill="none" stroke="url(#ig-arc)" strokeWidth="9" />
        <path className="i-draw i-arc" d={ARC} pathLength={1} fill="none" stroke="url(#ig-arc)" strokeWidth="1.4" />
        {/* искра бежит по кромке */}
        <path className="i-comet" d={ARC} pathLength={1} fill="none" stroke="var(--intro-spark)" strokeWidth="3" strokeLinecap="round" />

        {/* круги дорисовываются по очереди */}
        <circle className="i-ring i-ring-1" {...ring(900, -40, 410, 60)} fill="none" stroke="url(#ig-faint)" strokeWidth="1" opacity=".7" />
        <circle className="i-ring i-ring-2" {...ring(150, 570, 230, -110)} fill="none" stroke="url(#ig-faint)" strokeWidth="1" />
        <circle className="i-ring i-ring-3" {...ring(1530, 1110, 480, 200)} fill="none" stroke="url(#ig-r2)" strokeWidth="6" opacity=".35" />
        <circle className="i-ring i-ring-3" {...ring(1530, 1110, 480, 200)} fill="none" stroke="url(#ig-r2)" strokeWidth="1.2" />
        <circle className="i-ring i-ring-4" {...ring(1770, 700, 250, 150)} fill="none" stroke="url(#ig-r1)" strokeWidth="8" opacity=".35" />
        <circle className="i-ring i-ring-4" {...ring(1770, 700, 250, 150)} fill="none" stroke="url(#ig-r1)" strokeWidth="1.4" />

      </svg>

      <div className="intro-center">
        <div className="intro-mark-wrap">
          {/* волны от знака, когда дерево «распустилось» */}
          <span className="intro-wave" />
          <span className="intro-wave intro-wave-2" />
          <svg className="intro-mark" viewBox="0 0 66 54" fill="none">
          <path className="i-branch i-branch-stem" d="M33 16V34" pathLength={1} />
          <path className="i-branch i-branch-l" d="M33 16C33 26 10 24 10 34" pathLength={1} />
          <path className="i-branch i-branch-r" d="M33 16C33 26 56 24 56 34" pathLength={1} />
          <rect className="i-node i-node-top" x="25" y="2" width="16" height="14" rx="4" />
          <rect className="i-node i-node-l" x="2" y="34" width="16" height="14" rx="4" />
          <rect className="i-node i-node-m" x="25" y="34" width="16" height="14" rx="4" />
          <rect className="i-node i-node-r" x="48" y="34" width="16" height="14" rx="4" />
          </svg>
        </div>
        <img className="intro-word" src="/riven-wordmark.png" alt="" />
        <p className="intro-tag">
          Talk. Explore. <b>Branch.</b>
        </p>
      </div>
    </div>
  );
}
