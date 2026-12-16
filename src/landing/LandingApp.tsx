import { useState } from "react";
import { Download, Github, Grid3X3 } from "lucide-react";
import { BrandMark, BrandWordmark } from "../brand/Brand";
import Character from "../brand/Character";
import type { Expression } from "../brand/characterRig";
import { GITHUB_URL, RELEASES_URL } from "./download";

// The Pages build renames the editor to studio.html; the dev server keeps it at index.html.
const STUDIO_URL =
  typeof window !== "undefined" && window.location.pathname.endsWith("landing.html")
    ? "./index.html"
    : "./studio.html";

const EXPRESSIONS: [Expression, string][] = [
  ["neutral", "기본"],
  ["smile", "웃음"],
  ["wink", "윙크"],
  ["surprised", "놀람"],
];

const STEPS = [
  ["PSD 열기", "레이어를 눈, 입, 머리카락으로 알아봅니다."],
  ["표정 고르기", "마음에 안 드는 곳만 손보면 됩니다."],
  ["움직이기", "커서와 목소리에 반응하고, 투명 PNG로 저장됩니다."],
];

export default function LandingApp() {
  const [expression, setExpression] = useState<Expression>("neutral");
  const [mesh, setMesh] = useState(false);

  return (
    <div className="landing">
      <header className="landing-header">
        <a className="landing-brand" href="./">
          <BrandMark />
          <BrandWordmark />
        </a>
        <nav className="landing-nav">
          <a className="landing-link" href="./start.html">
            처음이라면 시작하기
          </a>
          <a className="landing-link" href={GITHUB_URL}>
            <Github size={17} aria-hidden="true" />
            GitHub
          </a>
        </nav>
      </header>

      <main>
        <section className="landing-hero">
          <div className="landing-copy">
            <h1>
              내 그림이
              <br />
              살아 움직여요
            </h1>
            <p>레이어 PSD 하나면 됩니다. 무료예요.</p>
            <div className="landing-actions">
              <a className="landing-button is-primary" href={STUDIO_URL}>
                브라우저에서 해보기
              </a>
              <a className="landing-button" href={RELEASES_URL}>
                <Download size={17} aria-hidden="true" />
                Windows 앱
              </a>
            </div>
            <a className="landing-start" href="./start.html">
              처음이라면 시작하기 →
            </a>
          </div>

          <div className="landing-demo">
            <Character expression={expression} mesh={mesh} />
            <div className="landing-controls">
              <div role="group" aria-label="표정">
                {EXPRESSIONS.map(([id, label]) => (
                  <button key={id} type="button" aria-pressed={expression === id} onClick={() => setExpression(id)}>
                    {label}
                  </button>
                ))}
              </div>
              <button type="button" aria-pressed={mesh} onClick={() => setMesh((on) => !on)}>
                <Grid3X3 size={15} aria-hidden="true" />
                메쉬
              </button>
            </div>
          </div>
        </section>

        <ol className="landing-steps">
          {STEPS.map(([title, text]) => (
            <li key={title}>
              <h2>{title}</h2>
              <p>{text}</p>
            </li>
          ))}
        </ol>
      </main>

      <footer className="landing-footer">
        <span>© 2026 KIM JINHO · MIT</span>
        <a href="./brand.html">브랜드</a>
      </footer>
    </div>
  );
}
