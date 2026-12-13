import {
  ArrowRight,
  Cpu,
  Download,
  Github,
  Layers,
  MonitorSmartphone,
  ShieldCheck,
  Sliders,
  Sparkles,
  Wind,
} from "lucide-react";
import { BrandMark, BrandWordmark } from "../brand/Brand";
import BrandLoop from "../brand/BrandLoop";
import InteractiveRigHero from "./InteractiveRigHero";

const GITHUB_URL = "https://github.com/jinhoOps/flat2rig";
const RELEASES_URL = "https://github.com/jinhoOps/flat2rig/releases";

function resolveStudioHref(): string {
  if (typeof window !== "undefined" && window.location.pathname.endsWith("landing.html")) {
    return "./index.html";
  }
  return "./studio.html";
}

const FEATURES = [
  {
    icon: Layers,
    title: "Zero-SDK WebGL2 47파츠 엔진",
    desc: "비공개 SDK 없이 4×4 큐빅 베지어 FFD, 하드웨어 스텐실 마스킹, 통합 Body→Neck→Head 순기구학을 MIT 클린룸 코드로 구동합니다.",
  },
  {
    icon: Wind,
    title: "12채널 Physics3 다단 진자 물리",
    desc: "앞·옆·뒷머리 S-웨이브, 바보털, 귀 반동, 2D 눈동자 젤리, 속눈썹 떨림, 치마·리본이 원에 종속되지 않고 독립적으로 흔들립니다.",
  },
  {
    icon: Sliders,
    title: "인앱 PSD 매핑 · PhotoCraft 왕복",
    desc: "외부 스크립트 없이 앱 안에서 레이어를 매핑하고 Rust ONNX 28점 피벗 자동 배치, 수정본 PSD 재가져오기, 뒷머리 QA까지 끝냅니다.",
  },
  {
    icon: Cpu,
    title: "로컬 분해 · 프라이버시 트래킹",
    desc: "로컬 ComfyUI Ming-Image · See-through · 작가 PSD를 모두 지원하며, One-Euro 필터·마이크 스펙트럼 립싱크·프라이버시 추적을 제공합니다.",
  },
  {
    icon: MonitorSmartphone,
    title: "Tauri v2 네이티브 펫 & Rust 브리지",
    desc: "Electron 대신 경량 Tauri v2 투명 클릭-스루 데스크톱 펫과 상시 로컬 HTTP/UDP 브리지(OBS · MCP 에이전트 · VTS)를 내장했습니다.",
  },
  {
    icon: ShieldCheck,
    title: "100% MIT 클린룸 오픈소스",
    desc: "코드 전체가 MIT 라이선스로 유지되며, 어떤 상용/AGPL 코드나 제3자 캐릭터 원화도 번들하지 않는 순수 제작 도구입니다.",
  },
];

const WORKFLOW_STEPS = [
  { num: "01", title: "준비 · PSD / 분해", text: "레이어 PSD 열기 또는 로컬 Ming · See-through 분해, 28점 자동 피벗 및 뒷머리 QA 진단" },
  { num: "02", title: "표정 · 47파츠", text: "눈 4종 · 입 7종 대체 모양과 표정 8종 조합, 커스텀 표정 썸네일 저장" },
  { num: "03", title: "조정 · Physics3", text: "눈/입 핸들 곡률, 12체인 물리 강도 · 바람, 앞머리 그림자 · 투과 효과 실시간 조정" },
  { num: "04", title: "라이브 · 펫 / OBS", text: "투명 PNG · 스튜디오 팩(.exp3.json) 내보내기, 데스크톱 펫, OBS / Agent MCP 연동" },
];

export default function LandingApp() {
  const studioHref = resolveStudioHref();

  return (
    <div className="landing-page">
      <header className="landing-header">
        <div className="landing-container landing-header-inner">
          <a className="landing-brand" href="#top">
            <BrandMark />
            <BrandWordmark />
          </a>
          <nav className="landing-nav" aria-label="주요 섹션">
            <a href="#workflow">제작 흐름</a>
            <a href="#features">핵심 기능</a>
            <a href="#runtime">데스크톱 vs 브라우저</a>
            <a href="./brand.html">브랜드</a>
          </nav>
          <div className="landing-cta-group">
            <a className="landing-btn-ghost" href={GITHUB_URL} target="_blank" rel="noreferrer">
              <Github size={15} />
              GitHub
            </a>
            <a className="landing-btn-primary" href={studioHref}>
              웹 스튜디오 열기
              <ArrowRight size={15} />
            </a>
          </div>
        </div>
      </header>

      <main id="top">
        <section className="landing-hero">
          <div className="landing-container landing-hero-grid">
            <div className="landing-hero-copy">
              <div className="landing-meta-strip">
                <span>MIT License</span>
                <span>·</span>
                <span>Zero-SDK WebGL2</span>
                <span>·</span>
                <span>47-Part + Physics3</span>
                <span>·</span>
                <span>Tauri v2 + Vite</span>
              </div>
              <h1>
                일러스트 · PSD 한 장에서
                <br />
                <span>47파츠 라이브 캐릭터</span>까지
              </h1>
              <p className="landing-lead">
                flat2rig는 복잡한 외부 리깅 툴 없이 앱 안에서 레이어 매핑, 28점 자동 피벗,
                12체인 다단 물리(Physics3), 실시간 트래킹, 데스크톱 펫과 OBS/Agent 브리지까지
                하나로 완결하는 클린룸 MIT 오픈소스 스튜디오입니다.
              </p>
              <div className="landing-hero-buttons">
                <a className="landing-btn-primary is-lg" href={studioHref}>
                  <Sparkles size={16} />
                  브라우저에서 바로 체험하기
                </a>
                <a className="landing-btn-secondary is-lg" href={RELEASES_URL} target="_blank" rel="noreferrer">
                  <Download size={16} />
                  Windows 앱 (.msi / .exe)
                </a>
              </div>
            </div>
            <InteractiveRigHero />
          </div>
        </section>

        <section id="workflow" className="landing-section">
          <div className="landing-container">
            <div className="landing-section-head">
              <h2>4단계 인앱 제작 워크플로우</h2>
              <p>정지 원화 보존에서 끝나지 않고 움직이는 캐릭터 완성까지 단일 워크벤치에서 이어집니다.</p>
            </div>
            <div className="landing-workflow-grid">
              {WORKFLOW_STEPS.map((step) => (
                <article key={step.num} className="landing-card">
                  <span className="landing-num">{step.num}</span>
                  <h3>{step.title}</h3>
                  <p>{step.text}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section id="features" className="landing-section">
          <div className="landing-container">
            <div className="landing-section-head">
              <h2>단순 뷰어를 넘어선 제작 · 진단 스튜디오</h2>
              <p>클린룸 MIT 코어 위에 실제 제작자들이 겪던 병목을 해결하는 기능을 통합했습니다.</p>
            </div>
            <div className="landing-feature-grid">
              {FEATURES.map((f) => {
                const Icon = f.icon;
                return (
                  <article key={f.title} className="landing-card">
                    <div className="landing-icon-tile">
                      <Icon size={18} />
                    </div>
                    <h3>{f.title}</h3>
                    <p>{f.desc}</p>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        <section id="runtime" className="landing-section">
          <div className="landing-container">
            <div className="landing-section-head">
              <h2>Tauri v2 데스크톱 vs Vite 브라우저</h2>
              <p>개인 로컬 환경에 맞춰 브라우저로 가볍게 실행하거나 데스크톱 앱으로 모든 기능을 사용하세요.</p>
            </div>
            <div className="landing-table-card">
              <table>
                <thead>
                  <tr>
                    <th>기능 영역</th>
                    <th>Tauri v2 + Rust 데스크톱 (메인)</th>
                    <th>Vite 브라우저 모드 (GitHub Pages)</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>레이어 PSD 매핑 · 47파츠 호환 · QA</td>
                    <td className="is-ok">지원 (고속 로컬)</td>
                    <td className="is-ok">지원 (100% 클라이언트)</td>
                  </tr>
                  <tr>
                    <td>WebGL2 스텐실 · Physics3 · 앞머리 효과</td>
                    <td className="is-ok">지원</td>
                    <td className="is-ok">지원</td>
                  </tr>
                  <tr>
                    <td>커서 추적 · 마이크 립싱크 · .flat2rig / PNG 저장</td>
                    <td className="is-ok">지원</td>
                    <td className="is-ok">지원</td>
                  </tr>
                  <tr>
                    <td>ONNX 얼굴/28점 검출 · Ming(ComfyUI) · See-through</td>
                    <td className="is-ok">지원 (로컬 GPU/CPU)</td>
                    <td className="is-muted">수동/기하 폴백</td>
                  </tr>
                  <tr>
                    <td>투명 클릭-스루 데스크톱 펫 · Rust OBS/MCP 브리지</td>
                    <td className="is-ok">지원 (네이티브 내장)</td>
                    <td className="is-muted">데스크톱 전용</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <section className="landing-section landing-brand-strip">
          <div className="landing-container landing-brand-card">
            <div>
              <span className="landing-num">DAYLIGHT DRAFTING ACRYLIC</span>
              <h2>종이 원화 위에 얹은 투명 제도 아크릴</h2>
              <p>
                원화 색채를 왜곡하는 네온과 글로우를 걷어내고, Graphite 먹색과 Studio Cobalt 기준선만으로
                정확한 제작 경험을 설계했습니다.
              </p>
              <a className="landing-btn-ghost" href="./brand.html">
                브랜드 모션 규격 보기
                <ArrowRight size={14} />
              </a>
            </div>
            <BrandLoop />
          </div>
        </section>
      </main>

      <footer className="landing-footer">
        <div className="landing-container landing-footer-inner">
          <div>
            <strong>flat2rig</strong> · Copyright © 2026 KIM JINHO · MIT License
          </div>
          <div className="landing-footer-links">
            <a href={studioHref}>스튜디오 열기</a>
            <a href="./brand.html">브랜드</a>
            <a href={GITHUB_URL} target="_blank" rel="noreferrer">GitHub 저장소</a>
            <a href={RELEASES_URL} target="_blank" rel="noreferrer">Releases</a>
          </div>
        </div>
      </footer>
    </div>
  );
}
