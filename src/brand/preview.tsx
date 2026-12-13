import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import Character from "./Character";
import { BrandMark, BrandWordmark } from "./Brand";
import "../design.css";
import "./preview.css";

const gold = new URLSearchParams(location.search).get("capture") === "gold";
const Gold = lazy(() => import("../../tools/stageshow/examples/tilted-stack"));

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {gold ? (
      <div id="example" className="gold-preview">
        <Suspense fallback={null}>
          <Gold />
        </Suspense>
      </div>
    ) : (
      <main className="brand-preview">
        <header>
          <a href="./" aria-label="flat2rig 편집기 열기">
            <BrandMark />
            <BrandWordmark />
          </a>
          <span>브랜드 모션</span>
        </header>
        <section
          className="brand-preview-feature"
          aria-label="로고 모션 미리보기"
        >
          <Character />
        </section>
        <p className="brand-preview-caption">
          로고 캐릭터 · 커서를 따라 보고, 누르면 폴짝 뜁니다
        </p>
        <div className="brand-assets">
          <a href="./brand/mark.svg" download>
            심볼 SVG
          </a>
          <a href="./logo.svg" download>
            로고 SVG
          </a>
        </div>
      </main>
    )}
  </React.StrictMode>,
);
