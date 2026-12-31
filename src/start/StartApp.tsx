import { useEffect, useState, type ReactNode } from "react";
import { Copy, Download } from "lucide-react";
import { BrandMark, BrandWordmark } from "../brand/Brand";
import { RELEASES_URL } from "../landing/download";
import { NODE_INSTALLER_URL, WINGET_COMMAND } from "./links";

const STEPS = [
  ["download", "받기"],
  ["node", "Node.js"],
  ["engine", "엔진"],
  ["broadcast", "첫 방송"],
  ["character", "내 캐릭터"],
  ["faq", "문제 해결"],
] as const;

const asset = (name: string) => `${import.meta.env.BASE_URL}${name}`;

export default function StartApp() {
  const [current, setCurrent] = useState<string>("download");

  useEffect(() => {
    // The sections did not exist when the browser looked for the address's #anchor.
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
    const update = () => {
      const atEnd = window.innerHeight + window.scrollY >= document.body.scrollHeight - 2;
      let found: string = STEPS[0][0];
      for (const [id] of STEPS) {
        const top = document.getElementById(id)?.getBoundingClientRect().top;
        if (top !== undefined && top < window.innerHeight * 0.4) found = id;
      }
      // At the end of the page the last steps cannot reach the top; a link to one still counts.
      const linked = window.location.hash.slice(1);
      const linkedShown = STEPS.some(([id]) => id === linked) && (document.getElementById(linked)?.getBoundingClientRect().top ?? -1) >= 0;
      setCurrent(atEnd ? (linkedShown ? linked : STEPS[STEPS.length - 1][0]) : found);
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("hashchange", update);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("hashchange", update);
    };
  }, []);

  return (
    <div className="start">
      <header className="start-header">
        <a className="start-brand" href="./">
          <BrandMark />
          <BrandWordmark />
        </a>
        <a href="./">처음 화면</a>
      </header>

      <nav className="start-progress" aria-label="진행 순서">
        <ol>
          {STEPS.map(([id, label], i) => (
            <li key={id}>
              <a href={`#${id}`} aria-current={current === id ? "step" : undefined}>
                <span>{i + 1}</span>
                <small>{label}</small>
              </a>
            </li>
          ))}
        </ol>
      </nav>

      <main>
        <h1>시작하기</h1>
        <p className="start-lead">
          Windows 기준이에요. 4단계까지 하면 클로이로 방송이 됩니다.
          <br />
          macOS 앱은 아직 없어요. 맥에서는 <a href="./studio.html">브라우저에서 해보기</a>만 됩니다.
        </p>

        <Step id="download" title="flat2rig 받기" text="설치 파일을 받아 실행하세요." current={current}>
          <a className="start-button" href={RELEASES_URL}>
            <Download size={17} aria-hidden="true" />
            Windows 앱 받기
          </a>
          <p>파란 경고 창이 뜨면 「추가 정보」를 누른 뒤 「실행」을 누르세요.</p>
          <Mock title="Windows의 PC 보호" tone="blue" caption="SmartScreen 경고 (그림)">
            <p>인식할 수 없는 앱의 시작을 차단했습니다.</p>
            <p>
              <u className="mock-mark">① 추가 정보</u>
            </p>
            <div className="mock-buttons">
              <span className="mock-mark">② 실행</span>
              <span>실행 안 함</span>
            </div>
          </Mock>
        </Step>

        <Step id="node" title="Node.js 24 설치" text="캐릭터를 움직이는 데 꼭 필요해요. 한 번만 하면 됩니다." current={current}>
          <h3>방법 A · 설치 파일 (추천)</h3>
          <a className="start-button" href={NODE_INSTALLER_URL}>
            <Download size={17} aria-hidden="true" />
            Node.js 24 설치 파일 받기
          </a>
          <p className="start-small">nodejs.org에서 바로 받는 공식 파일이에요.</p>
          <ol className="start-list">
            <li>받은 파일을 더블 클릭하고 「Next」를 누르세요.</li>
            <li>동의 칸에 체크하고 「Next」.</li>
            <li>폴더와 구성은 그대로 두고 「Next」.</li>
            <li>
              「Tools for Native Modules」 칸은 <strong>체크하지 말고</strong> 「Next」.
            </li>
            <li>「Install」, Windows가 물으면 「예」, 끝나면 「Finish」.</li>
          </ol>
          <div className="mock-row">
            <Mock title="Node.js Setup" caption="동의 화면 (그림)">
              <div className="mock-lines" />
              <p>
                <span className="mock-check is-on" /> I accept the terms
              </p>
              <div className="mock-buttons">
                <span>Back</span>
                <span className="mock-mark">Next</span>
              </div>
            </Mock>
            <Mock title="Node.js Setup" caption="이 칸은 비워 두세요 (그림)">
              <p>Tools for Native Modules</p>
              <p className="mock-mark">
                <span className="mock-check" /> Automatically install…
              </p>
              <div className="mock-buttons">
                <span>Back</span>
                <span className="mock-mark">Next</span>
              </div>
            </Mock>
          </div>

          <h3>방법 B · 터미널이 익숙하다면</h3>
          <p>시작 메뉴에서 「PowerShell」을 검색해 열고, 아래 줄을 붙여 넣은 뒤 Enter.</p>
          <Command text={WINGET_COMMAND} />

          <h3>설치 확인</h3>
          <p>PowerShell을 새로 열고 입력하세요.</p>
          <Command text="node -v" />
          <p>
            <code>v24.</code>로 시작하면 성공이에요. (<code>v22.18</code> 이상의 22 버전도 됩니다.)
          </p>

          <div className="start-trouble">
            <h3>잘 안 되나요?</h3>
            <dl>
              <dt>「node」를 인식할 수 없대요</dt>
              <dd>PowerShell과 flat2rig를 닫았다가 다시 여세요. 그래도 같으면 로그아웃했다가 다시 로그인하세요.</dd>
              <dt>v18, v20이 나와요</dt>
              <dd>옛 버전이에요. 위의 24 설치 파일을 그대로 실행하면 덮어써집니다.</dd>
              <dt>v26이 나와요</dt>
              <dd>아직 지원하지 않아요. Windows 「설치된 앱」에서 Node.js를 제거한 뒤 24를 설치하세요.</dd>
              <dt>회사 PC라 관리자 권한이 없어요</dt>
              <dd>설치에는 관리자 권한이 필요해요. IT 담당자에게 「Node.js 24 LTS 설치」를 요청하세요.</dd>
            </dl>
          </div>
        </Step>

        <Step id="engine" title="엔진 설치" text="캐릭터를 움직이는 별도 프로그램이에요. 한 번만 하면 됩니다." current={current}>
          <ol className="start-list">
            <li>flat2rig를 켜고 「방송하기」를 누르세요.</li>
            <li>위의 「엔진 설정」을 누르세요.</li>
            <li>「위 조건을 확인했고, 내려받는 데 동의합니다.」에 체크하세요.</li>
            <li>「설치」를 누르세요. 약 240MB를 받고, 몇 분 걸려요.</li>
            <li>「설치를 마쳤습니다.」가 나오면 「닫기」.</li>
          </ol>
          <p className="start-small">
            설치하면 약 480MB를 씁니다. 엔진(LangCore)은 AGPL-3.0이고, 함께 든 기본 캐릭터는 조건이 따로
            있어요. 내 캐릭터는 그대로 내 것이에요.
          </p>
          <Shot src="start/engine.png" width={520} height={454} alt="엔진 설치 창: 조건 안내, 동의 칸, 설치 버튼" />
        </Step>

        <Step id="broadcast" title="클로이로 방송 해보기" text="내 캐릭터가 없어도 바로 됩니다." current={current}>
          <ol className="start-list">
            <li>「방송하기」에서 「엔진 켜기」를 누르세요.</li>
            <li>
              「클로이 (기본 캐릭터)」를 고르세요. 처음이면 이미 골라져 있어요.
            </li>
            <li>「OBS에 추가」를 누르면 주소가 복사돼요.</li>
            <li>OBS에서 소스 + → 「브라우저」를 고르세요.</li>
            <li>URL에 붙여 넣고, 너비와 높이는 앱에 나온 숫자를 넣으세요.</li>
            <li>얼굴을 따라 움직이게 하려면 「웹캠」에서 「카메라 켜기」를 누르세요.</li>
          </ol>
          <Shot src="start/cast.png" width={1280} height={880} alt="방송하기 화면: 클로이, 카메라 켜기, OBS에 추가 버튼" />
          <p className="start-safe">카메라 화면은 앱에도 OBS에도 나오지 않아요. 캐릭터만 움직입니다.</p>
          <p>창을 닫아도 트레이에서 계속 방송돼요. 끝낼 때는 트레이 아이콘 → 「종료」.</p>
        </Step>

        <Step id="character" title="내 캐릭터 만들기" text="「만들기」 첫 화면에서 가진 것에 맞는 칸을 고르세요." current={current}>
          <Shot src="start/welcome.png" width={880} height={936} alt="만들기 첫 화면: 레이어 PSD, 그림, 완성된 캐릭터 세 칸" />
          <h3>레이어 PSD가 있어요</h3>
          <p>
            「레이어 PSD 열기」 → 눈 · 입 · 머리카락 확인 → 「재생」 단계의 「라이브로 움직이기」.
          </p>
          <h3>그림부터 시작해요</h3>
          <p>
            「AI로 파츠 그림 만들기」로 그림을 받고, 「파츠 시트 열기」로 여세요. 「See-through로 그림 분해」는 외부
            도구가 있어야 해요. 그다음은 위와 같아요.
          </p>
          <h3>완성된 캐릭터가 있어요</h3>
          <p>
            「캐릭터 폴더 열기」를 누르고 받은 결과 폴더를 그대로 고르세요. 폴더 안을 뒤질 필요 없어요. 그다음
            「방송하기로」를 누르세요.
          </p>
          <p className="start-safe">
            저장은 알아서 돼요. 첫 화면의 「최근 작업」에서 다시 여세요. 파일 메뉴의 「.flat2rig 파일로
            내보내기…」는 파일을 남에게 줄 때만 씁니다.
          </p>
        </Step>

        <Step id="faq" title="자주 묻는 문제" text="막힌 곳을 눌러 보세요." current={current}>
          <Faq q="엔진 설치가 실패해요">
            <li>디스크에 1GB 이상 비워 두세요.</li>
            <li>백신이 막았다면 차단 기록을 확인하고 다시 시도하세요.</li>
            <li>인터넷 연결을 확인하세요. 회사·학교망은 내려받기를 막기도 해요.</li>
          </Faq>
          <Faq q="엔진이 켜지지 않아요">
            <li>
              <code>node -v</code>가 24(또는 22.18 이상의 22)인지 확인하세요. <a href="#node">2단계</a>
            </li>
            <li>Node.js를 설치한 뒤에는 flat2rig를 다시 실행하세요.</li>
          </Faq>
          <Faq q="OBS에 아무것도 안 나와요">
            <li>flat2rig 「방송하기」 위쪽이 「엔진 켜짐」인지 확인하세요.</li>
            <li>「OBS에 추가」로 주소를 다시 복사해 붙여 넣으세요. 바뀌었을 수 있어요.</li>
          </Faq>
          <Faq q="클로이가 안 보여요">
            <li>지운 적이 있다면 「엔진 샘플」을 펼쳐 「클로이 다시 넣기」를 누르세요.</li>
          </Faq>
          <Faq q="받은 캐릭터 폴더가 안 열려요">
            <li>압축 파일이면 먼저 압축을 푸세요.</li>
            <li>받은 결과 폴더 자체를 고르세요. 그 안의 더 깊은 폴더가 아니에요.</li>
            <li>
              엔진이 없으면 열 수 없어요. <a href="#engine">3단계</a>를 먼저 하세요.
            </li>
            <li>
              「완성된 캐릭터가 없어요」가 나오면 캐릭터 폴더가 아니에요. PSD는 「레이어 PSD 열기」, 파츠 시트는
              「파츠 시트 열기」로 여세요.
            </li>
          </Faq>
          <Faq q="저장한 프로젝트는 어디 있나요">
            <li>첫 화면의 「최근 작업」에 있어요. 앱이 알아서 저장합니다.</li>
            <li>파일 위치는 「보관함 폴더 열기」로 볼 수 있어요.</li>
            <li>가지고 있던 .flat2rig 파일은 「파일에서 가져오기」로 여세요.</li>
          </Faq>
          <Faq q="새 버전은 어떻게 받나요">
            <li>새 버전이 나오면 앱 위쪽에 「업데이트」 버튼이 떠요. 「지금 설치」를 누르면 끝이에요.</li>
            <li>하던 작업은 먼저 저장되고, 앱이 잠시 닫혔다가 새 버전으로 다시 열려요.</li>
            <li>Windows가 설치를 허용할지 물으면 「예」를 누르세요. 취소하면 앱만 닫히고 예전 버전이 남아요. 다시 켜면 설치가 안 됐다고 알려 줘요.</li>
            <li>설치가 안 되면 업데이트 창에 이유가 나와요. 「다시 설치」를 누르거나 「다운로드 페이지 열기」에서 설치 파일을 받아 실행하세요.</li>
            <li>버튼이 안 보이면 「도움말 → 앱 버전 · 업데이트…」에서 직접 확인하세요. 새 설치 파일을 받아 그 위에 설치해도 됩니다.</li>
            <li>지금 버전은 방송하기 화면 왼쪽 위에도 작게 써 있어요. 문제를 알릴 때 그 화면을 찍어 보내면 돼요.</li>
          </Faq>
          <Faq q="같은 이름 캐릭터가 여러 개예요">
            <li>방송하기에서는 이름이 같으면 카드 하나로 묶여요. 카드 아래 「sd2」「v10」 같은 버전을 눌러 고르세요.</li>
            <li>지우려면 카드 오른쪽 위 휴지통을 누르세요. 지금 고른 버전만 엔진에서 지워지고, PSD와 프로젝트는 그대로예요.</li>
          </Faq>
          <Faq q="카메라 없이 움직여 보고 싶어요">
            <li>동작이 들어 있는 캐릭터는 「방송하기」 오른쪽에 「동작」 버튼(예: 대기, 인사)이 나와요.</li>
            <li>누르면 바로 움직이고, 한 번 더 누르면 멈춰요. 단축키는 Alt+Shift+O, P예요.</li>
            <li>카메라를 켜도 동작은 계속돼요. 「팔 따라하기」를 켜 두면 팔만 내 팔을 따라가고 나머지는 동작대로 움직여요.</li>
          </Faq>
          <Faq q="방송 중에 옷을 갈아입히고 싶어요">
            <li>옷이나 장신구가 들어 있는 캐릭터는 「방송하기」 오른쪽에 「옷과 장신구」 칸이 나와요. 누르면 방송 화면에서 바로 바뀌어요.</li>
            <li>고른 옷은 다음에 켤 때도 그대로예요. 다음 옷으로 바꾸는 단축키는 Alt+Shift+G예요.</li>
            <li>들고 휘두를 것이 있는 옷은 카메라에 팔꿈치와 손목이 보이면 한 번 휘두르고 잠깐 쉬어요. 「인사」 동작으로도 휘둘러요.</li>
            <li>칼처럼 궁극기가 있는 옷은(0.5.9부터) Alt+V를 누르면 몇 초 동안 멋있는 동작을 해요. 카메라를 켜 두면 그동안에도 얼굴은 나를 따라 움직여요. 게임을 하는 중에도 되고, 「옷과 장신구」 칸의 「궁극기」 버튼으로도 할 수 있어요. 다른 프로그램이 이미 쓰는 키라면 버튼 옆에서 바꾸세요.</li>
            <li>칸이 안 보이면 갈아입을 옷이 없는 캐릭터예요.</li>
          </Faq>
          <Faq q="얼굴을 따라 움직이지 않아요">
            <li>카메라를 쓰는 다른 앱(화상 회의 등)을 끄세요.</li>
            <li>
              Windows 설정 → 개인 정보 및 보안 → 카메라에서 「데스크톱 앱이 카메라에 액세스하도록 허용」을
              켜세요.
            </li>
          </Faq>
        </Step>
      </main>

      <footer className="start-footer">
        <span>© 2026 KIM JINHO · MIT</span>
        <a href="./">처음 화면</a>
      </footer>
    </div>
  );
}

function Step({
  id,
  title,
  text,
  current,
  children,
}: {
  id: (typeof STEPS)[number][0];
  title: string;
  text: string;
  current: string;
  children: ReactNode;
}) {
  const number = STEPS.findIndex(([s]) => s === id) + 1;
  return (
    <section className="start-card" id={id} aria-labelledby={`${id}-title`}>
      <div className="start-card-head">
        <span className="start-number" aria-hidden="true">
          {number}
        </span>
        <div>
          <h2 id={`${id}-title`}>{title}</h2>
          <p>{text}</p>
        </div>
        {current === id && <img className="start-guide" src={asset("brand/logo-icon.svg")} alt="" />}
      </div>
      {children}
    </section>
  );
}

function Command({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState("done");
    } catch {
      setState("failed");
    }
    window.setTimeout(() => setState("idle"), 2000);
  };
  return (
    <div className="start-command">
      <code>{text}</code>
      <button type="button" onClick={() => void copy()} aria-label={`${text} 복사`}>
        <Copy size={15} aria-hidden="true" />
        <span aria-live="polite">{state === "done" ? "복사됨" : state === "failed" ? "직접 복사" : "복사"}</span>
      </button>
    </div>
  );
}

/** Our own drawing of a generic dialog box, not a screenshot of anyone's software. */
function Mock({
  title,
  caption,
  tone,
  children,
}: {
  title: string;
  caption: string;
  tone?: "blue";
  children: ReactNode;
}) {
  return (
    <figure className={`mock${tone ? ` is-${tone}` : ""}`}>
      <div className="mock-window" aria-hidden="true">
        <div className="mock-title">
          {title}
          <b>✕</b>
        </div>
        <div className="mock-body">{children}</div>
      </div>
      <figcaption>{caption}</figcaption>
    </figure>
  );
}

function Shot({ src, alt, width, height }: { src: string; alt: string; width: number; height: number }) {
  return <img className="start-shot" src={asset(src)} alt={alt} width={width} height={height} loading="lazy" />;
}

function Faq({ q, children }: { q: string; children: ReactNode }) {
  return (
    <details className="start-faq">
      <summary>{q}</summary>
      <ul>{children}</ul>
    </details>
  );
}
