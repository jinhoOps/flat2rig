# flat2rig 구현 작업 지시서

작성일: 2026-11-15 · 개정일: 2026-11-16 · 2026-11-18 · 2026-11-19 · **2026-12-13 (`flat2rig v1.0` Clean-Room MIT 47파츠 스튜디오 로드맵 — 아래 "2026-12-13 새 실행 로드맵" 절이 최우선)**. 제품 범위의 기준은 [product-plan.md](product-plan.md)다.

---

## 2026-12-13 새 실행 로드맵 (Phase 0 ~ Phase 4 · 최우선)

| Phase | 상태 | 핵심 목표 및 완료 기준 |
| --- | --- | --- |
| **Phase 0 · 정리·기반 전환** | 완료 | • [LICENSE](../LICENSE) **MIT** 유지 및 클린룸 구현 규칙 수립([AGENTS.md](../AGENTS.md) §8): 외부 AGPL 코드 및 CC BY-NC-ND 에셋 일절 미사용<br>• `Tauri v2 + Rust` 데스크톱 메인(Electron 배제) + `Vite` 브라우저 듀얼 지원 확정<br>• 구 단일 이미지 규칙 합성(T8~T15) 아카이브 처리, [product-plan.md](product-plan.md)·[development-tasks.md](development-tasks.md)·[README.md](../README.md) 통합 |
| **Phase 1 · 코어 스튜디오 엔진 (`src/studio/`) 및 라이브 통합** | 완료 | • **클린룸 `src/studio/` 모듈**: 47파츠 계층(`partHierarchy.ts`), 4×4 큐빅 베지어 서피스/1D 베지어 패스 & `MultiPendulumChain`(`bezierWarp.ts`), 12체인 Physics3 엔진(`physics.ts`), 통합 `Body → Neck → Head` 순기구학 디포머(`deformer.ts`), 하드웨어 스텐실 & 애니메이션 효과 렌더러(`webglStudioRenderer.ts`)<br>• **앱 통합**: `GlMeshCompositor` WebGL2 스텐실 + 앞머리 그림자/투과 효과, `PlaybackSettings`/`src/io.ts` 왕복, `evaluateRigFrame` 12체인 물리 통합, `PlaybackPanel.tsx` 제어 |
| **Phase 2 · 앱 내 47파츠 제작기 · QA · 스튜디오 팩** | 완료 | • 47파츠 확장 PSD 매핑 타겟(`psdLayers.ts`, `workflow.ts`, `PsdMappingPanel.tsx`) + 18파츠 호환 유지<br>• 28점 랜드마크 기반 자동 피벗(`deriveStudioPivotsFromProject`) + `RigProfile.studioPivots` `.flat2rig` 저장 + 뒷머리 커버리지/이음새 QA(`rigQa.ts`, `LayerPreparePanel.tsx`)<br>• 스튜디오 팩(`rig.json` v2 + `expressions/*.exp3.json` + `qa-report.json`) ZIP 내보내기(`manifestExport.ts`, `ExportModal.tsx`) |
| **Phase 3 · 실시간 로컬 트래킹 · 립싱크** | 완료 | • Casiez et al. (2012) `OneEuroFilterBank`(`oneEuroFilter.ts`), RMS+스펙트럼 마이크 립싱크(`audioLipSync.ts`), 커서 추적·ARKit 52 블렌드셰이프 매핑·프라이버시 웹캠 추적(`faceTracker.ts`)<br>• `Viewport.tsx`·`PlaybackPanel.tsx` 실시간 트래킹(자동/커서/마이크/웹캠) 통합 |
| **Phase 4 · Tauri v2 네이티브 펫 · Rust 브리지 · MCP** | 완료 | • `src-tauri/src/pet.rs`: Tauri v2 투명 클릭-스루 데스크톱 펫 창(`?mode=pet`), `capabilities/default.json` 권한 등록<br>• `src-tauri/src/bridge.rs`: 외부 크레이트 추가 없는 Rust stdlib 루프백 HTTP(`127.0.0.1:17420`) + VTS UDP(`21412`) 로컬 브리지(`?mode=obs`, `/obs`)<br>• `scripts/flat2rig-mcp.mjs`: 무의존성 Node ESM stdio MCP 서버 |
| **Phase 5 · 랜딩 페이지 & GitHub Pages** | 완료 | • `landing.html` + `src/landing/`(실시간 `StudioPhysicsEngine` + `deformStudioPartMesh` 데모 캔버스 포함, `DESIGN.md` Daylight Acrylic 테마)<br>• `vite.config.ts`(`base: "./"` 멀티페이지) + `scripts/build-pages.mjs`(`dist-pages/`) + `.github/workflows/pages.yml` (`https://jinhoOps.github.io/flat2rig/`) |

> 아래 기존 작업 이력(`T0~T16`, `2026-11-19 방향 전환`, `B1~B8`)은 과거 체크포인트와 검증 기준선 기록으로 보존합니다.

---


## 개발자에게 전달할 지시

> 목표를 단순 정지 원화 보존에서 **원본의 시각적 정체성을 유지하면서 보이지 않는 숨은 영역까지 완성해 자연스럽게 움직이는 캐릭터 편집·재생기**로 정렬한다. 기존 Rust + Tauri v2, ort, delaunator, glam, React/Canvas·WebGL 기반과 `Part.mask` / `Part.fillMask` / `Part.texture` / `Part.compositeOrder` / `RigProfile.clippingTargets` 구조를 유지·확장한다.
> 개발 우선순위는 **`소체 피팅 → 숨은 영역 확장 → 원본과 자연스러운 합성 → 모션 시 겹침 검증`**이다. XYZ 모션 각도를 줄여 결함을 숨기지 않고, 독립 메쉬와 텍스처가 움직이는 상태에서 5대 모션·이음새 기준(기본 포즈 자연스러움, 얼굴·목 반대 이동 공백, 눈 감김 누출, 머리카락 이동 배경 노출, 경계 이중 선화/흰 테두리)을 통과시켜야 한다. PSD 인계는 고급 출력으로 유지한다.
> **(2026-11-18 보완)** 결함 0은 "원본처럼 보인다"는 뜻이 아니다. 숨은 영역 품질은 허용 모션에서 실제로 드러나는 **노출 영역**을 기준으로 측정하고, 개선 순서는 **측정(T14) → 노출 축소(T13) → 영역 유형별 합성(T9·T15) → 수동 보정(T11) → 게이트(T12)**로 진행한다. 근거는 [template-architecture-review.md](template-architecture-review.md) 2026-11-18 항목에 있다.

## 공통 작업 규칙

- `AGENTS.md`, `DESIGN.md`를 따른다. CodeGraph가 있으면 코드 위치·호출 관계를 먼저 확인한다.
- 현재 구현(`v0.2.0-3`: T0–T6 및 4단계 실루엣 적층 완료, T8 1차 구현 `79610ec`)과 신규 요구(T8 재검수, T9–T16 및 T7 잔여 검증)를 구분한다. 이미 구현된 경로를 중복 구현하거나 되돌리지 않는다.
- 각 작업은 실행 가능한 상태로 마친다. 전체를 재작성하거나 먼저 렌더러/추론 라이브러리를 교체하지 않는다.
- 수동·승인 파츠, 가변 머리카락 ID, 가시 영역(`mask`)과 숨은 영역(`fillMask`) 분리, 캐릭터 기준 L/R을 유지한다.
- ONNX 변경 시 `onnx-model-pipeline`, PSD/인계 변경 시 `cubism-psd-handoff` 스킬을 적용한다. 이번 목표 때문에 모델 재학습이나 SDK 도입을 선행 조건으로 만들지 않는다.
- 기존 작업 파일을 한꺼번에 스테이징하지 않는다. 구현 담당자는 자신이 바꾼 범위와 검증 자료를 명시한다.

## T0. 현재 기반을 확인하고 회귀 자료 고정

선행: 없음. 우선 확인: `analysis/templates.rs`, `analysis/parts.rs`, `src/io.ts`, `src/App.tsx`, 기존 파이프라인 테스트.

작업:

- 현재 수정된 역방향 smoothstep, 원화 가시 픽셀 보존, 동적 파츠·수동 수정 병합, 템플릿/머리 분리 옵션을 확인한다.
- 참고 PSD의 합성 이미지와 별도 일반형 2장·SD형 3장 이상을 고정 입력으로 준비한다. 참고 PSD 레이어는 가림 구조의 비교 자료로만 사용한다.
- 입력/기본 합성/보완 합성/눈·입 확대를 저장한다. CLI와 GUI의 래스터라이저 차이를 구분한다.
- 원화 유지 모드와 명시적인 스타일 변경 모드를 분리한다. 근거 없는 매칭 백분율을 품질 보증으로 사용하지 않는다.
- 재분석 시 수정·승인 상태의 기본/추가 파츠가 사라지거나 다른 파츠와 겹치지 않는지 확인한다. 보존 파츠끼리 이미 겹친 경우도 조용히 성공 처리하지 않는다.

완료: 원화 유지 모드에서 가시 마스크 합=원본 전경 알파, 가시 RGB 재합성 기준을 통과한다. 합성 테스트에서는 정확 일치를 검사하고, 실제 렌더 경로의 색/알파 오차는 허용값과 이유를 보고서에 기록한다. 가림 보완으로 새로 그린 영역은 별도 비교한다. 실패한 입력을 숨기지 않는다.

산출물: 재현 명령, 이미지별 분석/보정 상태, 비교 이미지, 현재 실패 목록. `docs/validation.md`의 기존 기록을 지우지 않고 새 검증을 구분해 추가한다.

## T1. 프로젝트 v3와 편집 데이터 계약

선행: T0. 주요 파일: `src/types.ts`, `src/io.ts`, `src/demo.ts`, 저장·불러오기 테스트.

작업:

- `RigProfile`, `ShapePreset`, `ExpressionPreset`, `PlaybackSettings`를 제품 계획서의 의미로 정의한다. 프리셋 ID와 표시 이름은 분리한다.
- `Project.schemaVersion`을 3으로 확장하고 v1/v2→v3 마이그레이션을 추가한다. 이전 데이터에는 원화 모양·REST·자동 움직임 기본값을 넣고 기존 파츠/보완을 보존한다.
- 모양 자산은 ZIP 내부 파일로 저장한다. 자산 참조·마스크 크기·캔버스 크기·숫자 범위·프리셋 수·압축 해제 총량을 검증한다. 누락 참조는 복구 안내 또는 명시적 오류로 처리한다.
- 기본 표정과 편집 결과를 저장한다. 일시적인 테스트 슬라이더 값·시간·물리 속도는 영구 설정과 분리한다.
- 모양/표정/리깅 조정도 기존 undo/redo 기록 대상에 포함한다. 슬라이더/핸들 드래그 한 번은 기록 한 단계로 처리한다.

완료: v1/v2 파일이 열리고 v3 저장 후 재열기에서 ID·파츠·원화·모양·표정·조정값이 유지된다. 모델 미설치 PC에서도 저장된 프로젝트를 편집·재생할 수 있다. 손상/초과 용량/알 수 없는 미래 버전 입력을 명시적으로 처리한다.

## T2. 공통 평가기와 렌더 경로

선행: T1. 주요 파일: `src/Viewport.tsx`, `src/engine.ts`, `src-tauri/src/core.rs`, `src/native.ts`. 신규 모듈 제안: `src/rig/evaluate.ts`, `src/rig/render.ts`.

작업:

- `Viewport.tsx`의 자동 포즈·깜빡임·물리를 평가기로, 캐릭터 합성을 공통 렌더 함수로 분리한다. 메쉬 오버레이·선택 UI는 편집 화면에 남긴다.
- 평가 입력은 프로젝트 프로파일·표정 선택/강도·수동 입력·시간/시간차다. 출력은 최종 파라미터·부위별 활성 모양·클리핑 정보다. 썸네일 렌더는 고정 시간과 초기 물리 상태로 결정적으로 실행한다.
- 입력을 기본값→표정→부위별 수동 조정→허용된 자동 동작→범위 제한 순으로 해결하고 물리를 적용한다. 부분 파라미터를 이전 프레임에 계속 더하지 않는다.
- 현재 자동 모션의 입 개폐는 사용자 재생의 기본 동작에서 제거한다. 테스트 기능으로 남기면 별도 스위치와 명칭을 둔다.
- 추가 부위 프로파일이 Rust/TS 변형에 영향을 주면 양쪽 계약을 함께 갱신한다. TS만 별도 수식으로 움직이게 두지 않는다.

완료: 기존 REST/대표 포즈가 리팩터링 전과 동일하고, 같은 입력을 고정 시간에 평가하면 같은 결과가 나온다. 반복 표정 전환에 드리프트가 없고 정지/재열기 후 물리 속도가 남지 않는다. 이후 PNG·재생 화면도 이 경로를 사용한다.

## T3. 눈 모양 라이브러리와 조정

선행: T0~T2. 주요 파일: `templates.rs`, `engine.ts`, `core.rs`, 신규 `src/rig/` 모듈, `Viewport.tsx`와 눈 편집 컴포넌트.

작업:

- 원래 눈/반감김/감은 눈/웃는 눈의 레시피를 일반형·SD형 기준으로 만든다. 원래 눈은 가시 원화 유지가 기준이다.
- 기존 눈 개폐·눈웃음·시선 파라미터를 재사용한다. 변형만으로 안 되는 모양은 버전이 있는 대체 파츠 세트로 생성한다.
- 눈 양 끝·위/아래 곡률·홍채 중심 등을 제한된 핸들로 조정한다. 정규화 좌표와 작업 캔버스 변환을 명시한다. 좌우 연결 편집은 반사 변환을 사용하고 L/R ID를 바꾸지 않는다.
- 흰자 클리핑, 감김에 따른 홍채/하이라이트 숨김, 원래 눈 픽셀 잔류를 처리한다. 생성 모양 적용은 현재 캐릭터의 미리보기와 원래대로 복귀를 제공한다.

완료: 좌/우 윙크, 감은 눈+자동 깜빡임, 웃는 눈+시선 극값을 정면/작은 고개 회전에서 확인한다. 눈이 두 벌 보이거나 홍채가 새거나 가림 보완 피부색이 튀지 않는다. 한쪽 조정이 다른 쪽에 의도 없이 적용되지 않는다. 생성 실패는 `수정 필요`다.

## T4. 입 모양 라이브러리와 조정

선행: T0~T2. 주요 파일: T3의 공통 모듈과 입 편집 컴포넌트. T3의 자산/핸들/클리핑 기반을 재사용한다.

작업:

- 원래 입/닫힌 입/A/I/U/E/O를 정의한다. 기존 `mouth`와 `mouthForm` 값을 달리한 것만으로 완료하지 않는다.
- 모양별 폭·개구 높이·둥글기·입꼬리·윗/아랫입술 곡선·입안 노출을 정의한다. 필요한 형상 축은 부위 프로파일에 명시하고 변형 또는 대체 파츠 세트를 선택한다.
- 입꼬리/위·아래 경계 핸들, 위치·크기, 벌어짐 강도를 조정한다. 입안은 피부 위로 새지 않고 닫힐 때 사라지게 한다. 혀/치아가 없으면 생성한 것처럼 표시하지 않는다.
- 기본 모양에서 원래 입을 유지하고 다른 모양으로 전환할 때 원래 입 선이 얼굴에 남지 않게 한다.

완료: 동일 크기의 7개 썸네일에서 모양 차이를 확인할 수 있고 U/O, I/E가 단순 크기 차이로만 처리되지 않는다. 입 개폐 0/0.5/1과 미소/화남 표정의 조합을 확인한다. 음성·음소 인식 기능으로 표시하지 않는다.

## T5. 표정과 리깅 세부 조정

선행: T3, T4. 주요 파일: `src/App.tsx`, `src/types.ts`, 신규 표정/조정 컴포넌트, 공통 평가기.

작업:

- 기본/미소/기쁨/화남/슬픔/놀람/캐릭터 좌·우 윙크를 제공한다. 썸네일은 현재 캐릭터로 렌더한다.
- 눈 모양·입 모양·눈썹·파라미터를 조합해 사용자 표정을 저장/복제/이름 변경/삭제한다. 원래 기본 상태는 삭제할 수 없게 한다.
- 표정 강도와 전환 시간, 고개·시선·머리 물리 강도와 안전 범위를 조정한다. 기본 고개 범위는 작게 시작하며 공식 파라미터 정의 범위를 임의로 줄이지 않는다. 프로파일의 안전 범위로 제한한다.
- 닫힌 눈/윙크의 소유권이 자동 깜빡임보다 우선하도록 한다. 모양 전환과 연속 파라미터 보간을 구분하고 선화 이중상·입안 깜빡임을 검사한다.
- 누락된 눈/입 세부 파츠에서는 해당 프리셋을 정상 완료처럼 적용하지 않는다. 보정 화면으로 연결한다.

완료: 표정을 빠르게 교체해도 이전 표정 값이 잔류하지 않고 기본 복귀가 정확하다. 강도 0/0.5/1, 단독/자동 모션 조합, undo/redo, 저장/재열기를 확인한다. 슬라이더만 움직이고 저장되지 않는 구현은 미완료다.

## T6. 기본 화면 전환과 앱 내 완결

선행: T2~T5. 주요 파일: `src/App.tsx`, UI 컴포넌트, `design.css`, `style.css`, `src/images.ts`, `src/io.ts`.

작업:

- 기본 흐름을 `준비 → 표정 → 조정 → 재생`으로 바꾸고 파츠/메쉬/모델 관리와 Cubism 인계는 고급 영역에 둔다. 기존 저장·단축키·오류·취소·드롭 동작을 유지한다.
- 전용 재생 화면에 수동 표정 버튼, 앱 포커스 단축키, 깜빡임/호흡/유휴 움직임 토글, 일시정지·기본 복귀를 제공한다.
- 현재 프레임을 투명 PNG로 출력한다. 체커보드·핸들·메쉬·선택 표시를 포함하지 않는다. 편집/재생과 동일한 평가 시점과 렌더 경로를 사용한다.
- 새 대체 모양을 기존 PSD 인계에서 어떻게 다룰지 표시한다. 이번 기본 인계는 원화 기반 기본 파츠이며 앱 표정이 Cubism으로 자동 이전되지 않는다고 안내한다. 활성 모양 출력 같은 추가 옵션은 실제 저장·재읽기·모드 계약을 구현한 뒤 노출한다.
- Windows 네이티브에서 모델 없는 저장 파일 재생과 오류/취소 복구를 확인한다. 설치 없는 배포를 표방하려면 별도 PC의 WebView2·ONNX 런타임 의존성과 자산 경로를 검증한다.

완료: Cubism 없이 이미지 입력·보정·모양 선택·표정 저장·재열기·재생·PNG 출력까지 완료한다. 브라우저 대체 분석 결과만으로 네이티브 분석을 검증했다고 보고하지 않는다.

## T0–T6 완료 상태 (`v0.2.0-3` 기반)

- **T0–T6 기반 구현 완료**: `RigProfile` / `ShapePreset` / `ExpressionPreset` / `PlaybackSettings` / `.flat2rig` schema v3, 공통 평가기(`src/rig/evaluate.ts`)·렌더러(`src/rig/render.ts`, `src/rig/glRenderer.ts`), 눈 4종·입 7종 대체 모양(`src/rig/shapes.ts`), 표정 8종·커스텀 저장, 4단계 하이브리드 실루엣 적층(`1 소체 → 2 이목구비 → 3 의상 → 4 머리카락`, `templates.rs`, `src/io.ts`) 및 `준비 → 표정 → 조정 → 재생` UI(`src/App.tsx`)가 반영되어 있습니다.

## T7. 회귀 검사와 사용자 확인 (`부분 완료 · 미검증 항목 유지`)

선행: T0~T6.

- `npm test`, `npm run build`, `cargo test --manifest-path src-tauri/Cargo.toml --lib`를 실행한다. 네이티브 기능 변경 시 `npm run test:native`의 범위와 실제 통과 항목을 확인한다. 모델 검사의 조기 반환은 추론 검증 통과로 세지 않는다.
- 프리셋 데이터 검증·v1/v2 마이그레이션·v3 왕복·참조 누락·수동 수정 보존·결정적 포즈 평가·Rust/TS 동등성·부위별 입력 충돌을 검증한다.
- 실제 원화 6장 이상에서 기본/각 눈·입/표정/작은 고개 조합을 같은 크기와 시점으로 기록한다. 정지 기본 상태 검사와 움직임 검사는 별개다. (현재 3종: `Himikan`, `Rritteang`, `Sutteang` 확보)
- Windows에서 장시간 반복 재생 후 메모리 증가·리소스 누수·물리 시간차 급증을 확인한다. 성능 목표는 작업 캔버스 긴 변 1,024px, 캐릭터 1개, 60초 재생에서 프레임 시간 p95≤33ms다. 대상 CPU/GPU·파츠 수·해상도를 기록한다. 2,048px는 별도 측정하고 실패 시 화면 미리보기 해상도를 낮추는 선택을 제공한다.
- 신규 사용자 3명의 15분 내 완료 목표를 측정한다. 자동 결과만의 성공과 보정 후 성공, 막힌 단계·소요 시간을 분리한다.

완료: 검사 결과, 비교 이미지, 수동 확인 범위, 남은 제한을 함께 제출한다. `2026-11-30` (`05217af`) 기준 Windows WebView2 네이티브 E2E(`test:native`)와 `1024px`/`2048px` 60초 실시간 재생 성능(`bench:native`: 74.94/74.83 FPS, `p95=13.4ms`, 힙 누수 없음), 다중 PSD·단일 이미지 10종 결합 T12 게이트(`artifacts/t12-combined/`)를 검증 완료했다. 실제 실행하지 못한 항목(신규 사용자 3인 테스트, 클린 Windows `.msi` 설치/자동 업데이트, 실제 Cubism Editor `.psd` 가져오기, 최종 사람 감성 육안 판정)은 `미검증`으로 남긴다. 새 제품 MVP의 통과 조건에 실제 Cubism 가져오기를 포함하지 않지만 기존 PSD 지원을 검증 없이 확대하지 않는다.

---

## 2026-11-19 재구축 계획 — "레이어 PSD → 리깅·재생" (V1·V2 검증 결과 반영, 이 절이 가장 우선)

### 검증 결과 요약
- **V1** (`c185a35`, `590fa7e`, `artifacts/v1/`): 사람이 완성한 Himikan 레이어를 `flat2rig-cli --from-layers`로 현재 리그에 넣으면 고개 ±30·반대 이동·머리카락·눈 감기가 **찢김·잔상 없이** 움직인다. 자동 경로의 결함은 모두 분리·숨은 영역 합성에서 온 것이다. 남은 결함: (a) 이음새 배경 노출 1,453 — 검사 오류가 아니라 실제(뒷머리↔칼라 상대 변위 59px 대 PSD 언더랩 0–14px, 옆머리↔옷 109px 대 7–17px, body 레이어 없음), (b) 덮개식 PSD 입에서 입 벌리기 붕괴(`core.rs` `mouth_inner` 3배 확대), (c) CLI 렌더 픽셀 깨짐(최근접 샘플링·공유 변 이중 합성·메쉬가 AA 가장자리를 자름; 앱 WebGL은 정상).
- **V2** (`009e6aa`, `29ae0f4`, `artifacts/v2/`): See-through(SIGGRAPH 2026, 로컬 RTX 4070S, 장당 약 9분·7.4GB, blockswap bf16)는 일반 비율 원화(Himikan·Sutteang)에서 **출발점으로 쓸 만하다** — Himikan 리그 결과가 사람 레이어와 비슷(이음새 구멍 1,327–1,409 대 1,453, `hair_back` IoU 0.98, 숨은 ΔE00 5–6). 한계: 입·코 숨은 영역 없음(입 안 열림), 눈썹·홍채·안경·흰자 깊이 순서 오류, 흰자 분리 없음, 이마 숨은 영역 회색·앞머리 자국(ΔE00 8.7–10.9), 목 숨은 영역 정답의 41%, 스카프·옆머리 미분리, 작은 파츠 시드 편차 큼(눈썹 IoU 0.38/0.70), **치비(Rritteang)에서는 사용 불가**(모자 누락·얼굴 색 오류). 가중치 OpenRAIL++ → 앱에 번들하지 않고 사용자가 설치하는 외부 도구로만 연동.

### 결론
앱은 **완성 레이어(PSD)를 받아 리깅·재생**하는 데 집중한다. 레이어는 ① 작가 PSD ② See-through 등 2D 일러스트 전용 분해 모델(외부·선택) ③ 둘 중 하나를 PhotoCraft로 고친 것에서 온다. 단일 이미지 자동 분리·규칙 기반 숨은 영역 합성은 신규 개발을 멈추고, B5가 동작하면 제거 여부를 결정한다.

### 재구축 작업 순서

| 순서 | ID | 작업 | 완료 기준 요지 |
| --- | --- | --- | --- |
| 1 | B4 | 공용 렌더 경로(CLI = 앱과 같은 결과) | 바일리니어·프리멀티플라이드 알파, 공유 변 이중 합성 제거, 메쉬가 레이어 AA 가장자리를 포함; Himikan 레이어 포즈 렌더 픽셀 깨짐 0(확대 비교), 앱 WebGL과 같은 포즈 렌더 차이 수치 기록 |
| 2 | B1 | 앱에서 레이어 PSD 열기 | PSD 레이어 → 파츠 역할 매핑(이름 규칙 + See-through 태그 + 수동 지정 UI), 합성 순서 = 레이어 순서, 가시 `mask` = 덮이지 않은 알파(알파 가중), `fillMask` = 덮인 알파, 비`normal` 블렌드는 바꾸지 않고 경고, 없는 파츠(body 등) 표시; `layer_input.rs` 재사용; AGENTS.md 2절 가시 분할 정의 개정 |
| 3 | B2 | 이음새 결합 변형(상대 변위 축소) | `SeamGraph`별로 이음새 양쪽 변형장을 결합해 뒷머리↔칼라·옆머리↔옷·목↔얼굴 상대 변위를 줄인다(파라미터 범위 축소 금지). Himikan 사람 레이어 이음새 구멍 1,453 → 목표 0에 근접, See-through 레이어도 같은 비교 |
| 4 | B3 | PSD식 입 리그 | 덮개식(입술 레이어가 입 안을 덮음)·분리식 입 모두 지원; 입 벌리기 = 입술 벌림 + 입 안 노출(3배 확대 대체), 입 모양 7종·표정과 연결; Himikan PSD 입 가이드 레이어(A/E/O/U 등) 활용 검토 |
| 5 | B5 | See-through 외부 연동(선택) | 사용자가 설치한 See-through 경로를 앱 설정에 등록 → 이미지 → PSD → B1 매핑 자동 채움; V2 변환 규칙(L/R·속눈썹 분리·깊이 순서 보정) 이식; 치비 등 약점 경고; 라이선스 안내; 미설치 시 안내만 |
| 6 | B6 | 프로젝트 v4 = 내부 `art.psd` + `rig.json`, PhotoCraft 왕복 | v3 읽기 유지, v4 왕복; 외부 편집 후 다시 가져오기(가시 영역 변경 경고, 출처 `manual`) |
| 7 | B7 | 자동 분리 경로 정리 | B5 동작 후 단일 이미지 자동 분리·규칙 합성(T9·T10·T15)을 제거 또는 "실험" 메뉴로 격리 — 사용자 결정 |
| 8 | T12 | 검증 게이트 | 5대 결함 + 원본감 + 원화별 사람 육안 판정, PSD 출력 PhotoCraft 확인 |

- **진행 상태 (2026-11-19)**
  - B4 완료: 공용 래스터라이저 `f43617a`, 메쉬 알파 > 0 전체 포함(Rust/TS) `fcdde6c`, 측정 도구 `0325054`. 후속 3건 완료(`bf9ca96` — `eye_seal` 화면 불투명도 게이트, `render.ts` 1/256 top-left 래스터라이저, `maxDepthPx` 감소 원인 증명). Tauri 창 육안 확인 `미검증`.
  - B1 완료: PSD 파싱·매핑 제안 `2c5c71e`, 앱 매핑 화면·파츠 생성·프로젝트 기록 `0d63d38`, AGENTS.md 2절 레이어 입력 정의 `a86c55f`. Himikan 59 → 22파츠(제안 57/59 일치), See-through PSD 재생 확인(브라우저). 후속: See-through 깊이 순서 보정(B5), 생성 약 15초(B6), WebView2 `미검증`.
  - B5 완료(`78d158a` + `ce98e05`): V2 규칙·가역 깊이 수정 + 외부 See-through 설치 확인/실행 Tauri 커맨드·모달 UI 구현. 앱 UI 실 GPU 실행은 `미검증`.
  - B2 완료(`7f99341` + CP2 비교·불변량·문서 검증): `derive_torso_frame` + 야코비안 안전 `hair_body` 이음새 결합 및 Rust↔TS 일치(`tests/fixtures/hair-body-parity.json`). 4개 데이터셋 구멍/노출 감소 확인(`himikan-truth` 1,453→797, `st-himikan` 1,409→474, `st-sutteang` 11,225→1,969, `default` 103→83). 잔여 과제: `himikan-truth` 동일 칼라 띠 `clothes > neck`(29곳), 덮개식 입(B3), Tauri 데스크톱 앱 실화면 육안 확인 `미검증`.
  - B3 완료(`f627a40`): 덮개식(cover-style)·분리식(stretch-style) 입 자동 감지(`derive_mouth_frame`/`deriveMouthFrame`) 및 개구부 클램프 변형(`deform_with_shapes`/`deform`), 정지 `mouth_inner` 원화 보존(`raster.rs`·`render.ts`), Rust↔TS 일치(`tests/fixtures/mouth-rig-parity.json`). Himikan 정지 포즈 `dE00 > 5` `130→98`(입 영역 차이 `0`), `mouth=1` 턱·목 관통 해소, 실 ONNX `default` 회귀 0. WebView2 실화면 7종 입 모양 UI 확인 `미검증`.
  - B6 완료(`63ca24d` + `c01da75`): 프로젝트 schema v4(`art.psd` + `rig.json` + 바이너리 `source`/`original`/`masks`) 저장/읽기, v3 하위 호환, 외부 편집 `art.psd` 변경 분석/적용(`projectReimport.ts`, `splitVisibleFill` 불변식, 비지원 블렌드 거부), 앱 UI 내보내기·다시 가져오기 경고 모달(`ArtPsdReimportModal.tsx`, 가시 영역 변경 확인/비지원 블렌드 차단) 및 PSD/v4 속도 개선(Himikan 1365×2048 22파츠 `buildPsdParts` 867ms + `partsFromLayerBuild` 2,495ms ≈ 3.4s, `loadV4` 61,216ms→2,475ms). PhotoCraft MCP 실 왕복 확인(`art.psd` 열기/저장 후 22레이어 무손실 재가져오기 + `cubism_export.psd` 31레이어 열기 경고 0). WebView2 실화면·Cubism 가져오기는 `미검증`.
  - B7 완료(`496c607`): 레이어 PSD + See-through 분해를 앱 기본 워크플로우로 전면 배치하고, 기존 단일 이미지 자동 분리(T9·T10·T15) 경로는 상단 `실험` 메뉴, 시작 화면 접이식 `<details>`(`실험 기능 · 내장 단일 이미지 자동 분리`), 및 `1 준비` 탭 안내 배너(`isExperimentalAutoProject`)로 격리(오프라인 폴백·CLI·기존 테스트 보존). WebView2 실화면 `미검증`.
  - T12 자동 검증 게이트 완료(`0f39df2` → W2 다중 PSD·일본어 휴리스틱·`layerBand` `20268d9` → 병합 10종 재실행 `artifacts/t12-combined/REPORT.md`): 5종 레이어(`himikan-b1`, `haru-psd`, `sutteang-psd`, `st-himikan-b5`, `st-sutteang-b5`) + 5종 단일 이미지(`default-himikan/sutteang/ritteang/sd1/sd2`) 전수 실행 및 잔여 결함·`Haru` 인터리빙 정직 보고.
  - WebView2 실화면·60fps·`T11b′`·W4 방법론 완료(`386969b`, `9bd9931`, `f464cab`, `f4bc6c9`, `05217af`): `npm run test:native` B1–B7 통과(예외 0), `npm run bench:native` 60초 1024px `74.94 FPS`/`p95=13.4ms`·2048px `74.83 FPS`/`p95=13.4ms` 통과, `T11b′` 노출 경고 패널·가시/유효 텍스처 토글 구현, 차세대 `v0.3` Auto-Glue + Lipschitz 스키닝 제안서([next-methodology-proposal.md](next-methodology-proposal.md)) 및 프로토타입(`tools/experiments/proto_seam_budget_skinning.py`) 작성.
  - v0.3 Auto-Glue 스키닝 통합 완료: 전 데이터셋 접힘 0, PSD 3종 이음새 구멍 감소, 60초 p95 13.4ms 유지. 단일 이미지 경로는 구멍이 늘어 Auto-Glue를 껐다. See-through 1종(`st-himikan-b5`)의 구멍 증가는 남아 있다([validation.md](validation.md) 2026-12-01).
  - 잔여 `미검증`: 실제 Live2D Cubism Editor `.psd` 가져오기, 신규 사용자 3인 사용성 테스트, 미설치 클린 PC `.msi` 설치, 최종 사람 감성 육안 승인 판정.
- **B8 Ming-Image 레이어 분해 연동 (2026-12-05, V3 검증 후 사용자 승인)** — Ming-Image-0.2-Design-Layer(inclusionAI, MIT)를 See-through와 같은 외부 도구 자리에 붙인다. 가려진 영역을 실제로 생성하고(치비 포함), Himikan에서 숨은 색이 See-through보다 정답에 가깝다([validation.md](validation.md) V3).
  | 단계 | 작업 | 완료 기준 |
  | --- | --- | --- |
  | B8-1 | 모델 레이어 + 원화 합성 → PSD(`src/ming.ts`) | 보이는 픽셀 = 원화(재합성 ΔE00 ≈ 0), 가려진 픽셀만 생성, 레이어 이름 = See-through 태그, XMP 생성기 기록, B1 매핑 화면 안내·한계 표시, 프로젝트 `layerSource.generator` 기록 |
  | B8-2 | 로컬 ComfyUI 연동(Rust 커맨드) | 설정에 서버 주소 등록·노드/모델 확인, 이미지 업로드 → 범용 프롬프트 실행 → 레이어 내려받기 → 합성 PSD 열기, 진행·취소(`/interrupt`), 미설치·서버 꺼짐 안내 |
  | B8-3 | 머리 확대 2차 실행 | 1차 얼굴 레이어 범위로 머리를 잘라 다시 분해, 눈·눈썹·입 레이어를 교체; Himikan 흰자·홍채·속눈썹 분리 재현 |
  | B8-4 | 역할 확인 | 프롬프트 순서가 어긋난 레이어(중복·빈 레이어)를 경고하고 B1 매핑 화면에서 고친다 |
  | B8-5 | 실 GPU 앱 실행·기록 | 데스크톱 앱에서 3장 실행, 리그 수치·사람 육안 판정 기록 |
  - 진행 상태: B8-1 완료. B8-2·B8-3·B8-4 완료(2026-12-05, 실제 ComfyUI로 확인, [validation.md](validation.md) "B8-2~4"). B8-5 남음: 데스크톱 앱 UI에서 실 GPU로 3장 실행 + 사람 육안 판정.
  - B8-1 기록: 이음새 구멍이 원시 Ming보다 늘었다(Himikan 344 → 580, Rritteang 541 → 21,353, 노출 면적은 +9% / +2%) — [validation.md](validation.md) "B8-1".
- 위 "방향 전환" 절의 G1a(LaMa)는 2D 일러스트 전용이 아니라서 중단했다(사용자 조건: 2D 일러스트 전용·레퍼런스 검증 사례가 있는 모델만).
- 모든 작업은 테스트 통과 체크포인트마다 커밋한다.

## 2026-11-19 방향 전환 (이 절이 아래 "T8 이후 실행 순서"보다 우선)

### 왜 바꾸는가

T8–T15(6개 작업)는 숨은 픽셀을 **손으로 만든 규칙**(국소 색상 필드·팔레트 레벨셋·선 연장)으로 채우는 방향을 보완해 왔다. 결과는 다음과 같다.

- **수치 개선 폭이 작고 정체**: 홀드아웃 의상 ΔE Himikan 11.29→11.26, Sutteang 7.66→7.72(악화), T15 연장 획 원화 3종 합계 11개, 선화 끊김 Rritteang 11→11.
- **원화 3장에 맞춘 임계값 15개 이상과 예외 규칙**(T9 남은 제한 (f), Rritteang 목 줄무늬 비율 규칙 등). 새 원화에서 일반화된다는 근거가 없다.
- **정지 합성 비트 동일 조건**(T10 `merge_rest_invariant`, T15 rest gate)이 모든 개선을 얇은 경계 띠 안에 가뒀다. 이는 원본 보존 자체를 목적으로 삼지 말라는 제품 원칙(product-plan 1절)과 어긋나는 설계 편향이다.
- **대리 지표만 최적화**: 사람의 움직임 육안 확인(T7)이 `미검증`인 채로 노출 띠 ΔE를 개선해 왔다.
- **실제 모션 렌더 육안 판정(2026-11-19, `artifacts/t15/after/<원화>/motion_turn.png`, `fill_only.png`)**: 가장 눈에 띄는 결함은 숨은 띠의 색차가 아니라 **분리·형태 수준**이다.
  - (A) 분리 오류: Sutteang 머리카락 파츠 안에 원화 배경(황토색)이 남아 고개를 돌리면 드러남, Rritteang·Sutteang 머리카락 끝 조각이 찢겨 떨어짐, Rritteang 안경 조각화.
  - (B) 숨은 영역 형태·질감: Himikan 어깨 옆 머리카락 잔상(회색 번짐), 숨은 영역이 소체 템플릿 모양 그대로(앞머리 아래 직선 절단, 칼라 단색 그라데이션).
  - (C) 잔여 선화: Rritteang 볼의 검은 점선.

Live2D 실무에서 숨은 영역은 규칙으로 만들지 않고 **작가가 PSD 파츠 레이어에 직접 그리거나, 인페인팅 초안을 손본다.** 따라서 데이터의 중심을 PSD로 옮기고, 자동 채움은 학습된 인페인팅을 주 경로로, 수정은 외부 편집기(PhotoCraft 등) 왕복으로 해결한다.

### 유지하는 것

`mask`(가시)와 `fillMask`(숨은) 분리, 가시 `mask` 파츠별 합 = 원화 전경 알파, `deform`/`PARAM_DEFS`와 Rust↔TS 일치, T13 이음새·노출 맵(인페인팅·편집이 **어디를** 채워야 하는지의 기준), T14 하네스(비교 도구로 유지), 가변 머리카락 ID, PSD `normal` 전용 출력(AGENTS.md 5·6절).

### 중단·축소하는 것

- 규칙 기반 합성기(T9·T10·T15 경로)의 추가 보완은 중단한다. 현재 결과는 **폴백**으로 남기고 새 임계값·예외 규칙을 더하지 않는다.
- 앱 내 숨은 텍스처 스무딩·스탬프 브러시(구 T11b 1번 항목)는 만들지 않는다 — 외부 편집기 왕복(P3)이 대체한다.
- 정지 합성 비트 동일 조건 완화(예: 유효 정지 합성 ΔE00 < 1 허용)는 **사용자 결정 대기**. 결정 전까지 기존 조건 유지.

### 새 실행 순서

| 순서 | ID | 작업 | 상태 | 완료 기준 요지 |
| --- | --- | --- | --- | --- |
| 0 | R0 | 현 결과 육안 판정 | CLI 렌더 판정 기록(위 A·B·C), **사용자 앱 내 확인 대기** | 원화 3종 결함을 분리/형태/색/선 범주로 기록 |
| 1 | T11a | PhotoCraft식 작업 공간 레이아웃 + 도트 고양이 진행 표시 | 진행 중(체크포인트 커밋) | 기능 손실 0, 1280/1024px |
| 2 | G1a | 로컬 인페인팅 타당성 조사(LaMa 계열 ONNX) | 계획 | 라이선스·크기·CPU 지연, 원화 3종 파츠별 숨은 영역 Python 결과를 현 합성기와 나란히 육안 + T14 비교 → 채택/기각 근거 |
| 3 | P1 | 레이어 PSD 열기(정식 입력) | 계획 | Himikan PSD를 열어 레이어 → 파츠 역할 매핑(사용자 확인 UI), 합성 순서 = 레이어 순서, 가시 `mask` = 상위 레이어에 덮이지 않은 알파, `fillMask` = 나머지 알파, 비`normal` 블렌드는 조용히 바꾸지 않고 표시 |
| 4 | P2 | 프로젝트 = PSD + `rig.json` (`.flat2rig` schema v4) | 계획 | 그림 데이터는 내부 `art.psd`(파츠당 레이어 1개, 숨은 영역 포함, `normal`), 리깅·표정·모양·기준점·출처는 `rig.json`; v3 읽기 유지, 왕복 테스트 |
| 5 | P3 | 외부 편집기 왕복(구 T11c, PhotoCraft 우선) | 계획 | "PhotoCraft에서 편집" → 저장 감지/다시 가져오기; 가시 `mask` 영역 변경은 경고·확인, 그 밖의 변경은 `fillMask`·숨은 텍스처로 반영, 출처 `manual` |
| 6 | G1b | 인페인팅 주 경로 통합 (G1a 채택 시) | 계획 | `models/manifest.json` 등록·Python↔Rust `ort` 오차 검증, 파츠 단독 문맥(다른 파츠 픽셀 사용 금지)으로 노출 영역 채움, 출처 `generated`, 규칙 합성은 폴백 |
| 7 | T11b′ | 숨은 영역 보기·경고(축소) | 계획 | 편집 대상 전환·파츠 단독 보기·노출 오버레이·최대 노출 포즈 미리보기·경고 목록 — 수정 자체는 P3 |
| 8 | T12 | 5대 결함 + 원본감 + **육안 판정** 게이트 | 계획 | 기존 T12 + 원화별 모션 렌더 사람 판정 기록, PSD 출력 PhotoCraft 검증 |

- 분리 오류(A)는 PSD 입력(P1)이면 원천적으로 사라지고, 단일 이미지 경로에서는 P3 수정과 G1 인페인팅으로 보완한다. 분리 모델 개선은 R0 사용자 확인 결과를 보고 별도 작업으로 판단한다.
- 모든 작업은 **테스트가 통과하는 체크포인트마다 커밋**한다(워커는 커밋하지 않고 체크포인트를 보고, 코디네이터가 검수·커밋).

## T8 이후 실행 순서 (2026-11-18 재정렬)

> 2026-11-19 이후 남은 작업의 순서는 위 "방향 전환" 절을 따른다. 아래 표는 T8–T15 기록으로 유지한다.

작업 ID는 추가된 순서이며 실행 순서가 아니다. 아래 표의 순서대로 진행한다. 아래 본문도 이 순서대로 배치했다.

| 순서 | ID | 작업 | 상태 | 이 순서인 이유 |
| --- | --- | --- | --- | --- |
| 1 | T8 | 부위별 모션 비례 겹침 여유분 | 1차 구현(`79610ec`), Windows 미검증 | 틈 방지의 최소 조건 |
| 2 | T13 | 이음새 계약(`SeamGraph`)·노출 맵(`ExposureMap`)·결합 변형 | T13a 구현(이음새 계약·포즈 포락선·수치 여유분·커버리지 검사, 테스트 통과, Windows 원화 모션 미검증) · T13b 구현(노출 맵·이음새 결합 변형·CLI/고급 화면 오버레이·눈썹/윗눈꺼풀 숨은 영역, 테스트 통과, 원화 3종 CLI 수치 기록, 원화 이음새 `holes` 0 미충족(결합 전부터 있던 구멍), 숨은 영역은 결합 전/후 max 요구량으로 생성, Windows 앱 모션·오버레이 GUI 미검증) | T8 상수 복제를 대체하고, 이후 모든 작업의 기준 영역(노출 밴드)을 제공 |
| 3 | T14 | 원본감 평가 하네스(정답 PSD·자기 지도 홀드아웃) | 구현·기준선 기록(CLI `--eval-holdout`/`--eval-truth`, `stats.json` `fidelity`, 원화 3종 홀드아웃 + Himikan 정답 비교 수치·비교 이미지, 기본 실행 출력 불변 확인, 테스트 통과; 임계값 미정 → 판정 없음, Windows 앱 `미검증`) | 합성기를 바꾸기 전에 현 기준선을 측정해야 개선을 판정할 수 있음 |
| 4 | T9 | 경계 후광 제거·영역 유형 분류(`fillRegion`)·`flat/cel` 팔레트 필드 | 구현 · 부분 충족(`cargo test` 63/63, `clippy`, `npm test` 45/45, `tsc` 통과; 원화 3종 + Himikan 정답 전/후 수치·비교 이미지 기록; 분할·숨은 영역 불변(상위 레이어 이음새 오버레이 `fillMask`만 증가), 정지 렌더 이음새 외곽선 원래 수준 유지; `flat/cel` 개선은 목·`clothes_inner`·의상 정답에 한정, Sutteang 홀드아웃 의상 소폭 악화, 세일러 칼라 평탄화는 T15/T16 범위로 판정; Windows 앱 `미검증`) | 넓어진 T8 밴드가 오염된 시드로 칠해지는 문제를 먼저 해소 |
| 5 | T10 | 눈·입 클리핑 밀폐 | 구현 · 부분 충족(단일 눈 변형장·클리핑 단일 규칙·누출 검사기·포락선 `eyeSeal` 51포즈·정지 불변 합성·속눈썹 선 연장, 테스트 통과; 원화 3종 누출 98–99.5% 감소·틈 98–100% 감소했으나 0건 미달(눈 끝·현 조각, 위치는 validation.md), 윗눈꺼풀 선 끊김 0, 정지 기본 포즈 합성 HEAD와 0px 차이; Windows 앱 표시 `미검증`) | T9 텍스처 위에서 클리핑 정합 |
| 6 | T15 | 선화·구조 연장 | 구현 · 부분 충족(선화/채색 분리·획 연장·숨은 윤곽선·이중 선화 가드, 병합 뒤 실행·정지 합성 HEAD와 0px·`fillMask` 감소 0·T10 눈 검사기 동일, 교차 레이어 이중 선화 원화 3종 0px; 연장 획 0/8/3·숨은 윤곽선 37/296/0px로 제품 효과 작음, T14 홀드아웃 선화 끊김 Himikan 9→7·Sutteang 10→7·Rritteang 11→11·Himikan 정답 129→129; Windows 앱 `미검증`) | 색 필드가 안정된 뒤 선 레이어를 얹음 |
| 7 | T11 | 노출 영역 중심 수동 보정 | 계획 | 자동 결과의 유형·신뢰도가 정해진 뒤 보정 UI가 의미를 가짐 |
| 8 | T12 | 5대 결함 + 원본감 게이트 | 계획 | 최종 회귀 기준 |
| 9 | T16 | (조건부) 질감 예시 합성 / 생성형 인페인팅 연구 | 보류 | T14 수치가 `texture`/`semantic` 한계를 보일 때만 착수 |

## T8. 부위별 모션 비례 겹침 여유분(`fillMask`) 확장 (`1차 구현 · 재검수 항목 있음`)

선행: `v0.2.0-3` (T0–T6). 주요 파일: `src-tauri/src/analysis/templates.rs`, `src-tauri/src/core.rs`, `src/engine.ts`.

상태: `79610ec`에서 `core::part_overlap_margins` / `engine.ts` `partOverlapMargins` / `recommended_fill_radius`와 `templates.rs` 적용부가 반영되었다. Windows 원화 모션 검증 기록은 없다(`미검증`). 2026-11-18 검수에서 아래 재검수 항목을 확인했고, 구조적 해결은 T13에서 한다.

- **상수 복제**: `deform` 계수를 폐형식으로 옮겨 적어 같은 상수가 Rust `deform`·Rust 여유분·TS 여유분 세 곳에 있다. `deform`을 수정하면 여유분이 조용히 어긋난다. → T13a에서 템플릿 숨은 영역 생성은 `deform` 수치 샘플링 여유분으로 바뀌었고, 폐형식은 이음새가 없을 때의 폴백(`part_overlap_margins`/`partOverlapMargins`, 수동 보정 반경)으로만 남는다. 폴백 자체의 상수 복제는 그대로다.
- **검증 표본 부족**: 테스트가 목-옷깃 1점, 옆머리-앞머리 1점, 단일 포즈만 확인한다. 이음새 전체 경계와 포즈 포락선의 최댓값을 보장하지 않는다.
- **역할 기반 위반** (`2a` 구현됨 · 테스트 통과, Windows 원화 모션 `미검증`): Rust `recommended_fill_radius`는 ID 접두사로, TS `recommendedFillRadius`는 `role`과 ID 접두사를 섞어 분기했다. 이제 양쪽 모두 `role`(명시 역할 우선, 없으면 Rust `core::infer_part_role` / TS `inferPartRole` 한 곳의 ID→역할 폴백)으로만 분기한다. `hair_back` → `hair_back_underlap`, `hair_front`·`hair_side_L/R` → `max(hair_side_front_seam, hair_hat_root)`, `neck` → `max(neck_collar_x, neck_collar_y, neck_chin_y)`, `face`(`face_detail` 포함) → `face_scalp_margin`, `body`·`clothes`·`hands` → `clothes_hair_underlap`, `eye` 중 `_white`/`_iris` → `max(eye_gaze_x, eye_gaze_y)`, 그 외 → `max(6, ceil(max(8, eye_dist)·0.08))`. 공유 표 `tests/fixtures/fill-radius-parity.json`(해상도 4종 × 가변 머리카락 `hair_front_2`·`hair_side_L_2`·`hair_side_R_3`·`hair_back_3` 등 52파츠, 역할 추론 표 포함)을 `cargo test`와 `tests/pipeline.test.ts`가 함께 읽어 같은 반경을 단언한다. 여유분 값은 바꾸지 않았다(역할과 ID가 일치하는 항목은 2a 이전 TS 값과 동일). 변경된 동작은 명시 역할이 ID 접두사와 충돌할 때 역할이 이긴다는 점뿐이며, 이전 Rust에서 `face_detail`이 일반 반경으로 떨어지던 TS 불일치도 해소됐다. 남은 제한: 눈 흰자/홍채 구분은 `eye` 역할 안의 ID 접미사에 의존하고, `templates.rs` `apply_motion_proportional_underlaps`의 ID 기반 이음새 적용과 상수 복제는 T13 범위로 남는다.
- **품질 트레이드오프**: 여유분이 넓어질수록 시드에서 먼 조화 보간 픽셀이 늘어나 노출 시 뭉개진 영역이 커진다. T9·T14 없이 여유분만 더 키우지 않는다.

작업:

- 고정 `2~4px` 또는 `seam_r = clamp(8..14)` / `clothes_dil3 = 3px` 상한에 묶인 숨은 영역 언더랩을 **원화 해상도(`HeadFrame.hh`, `eye_dist`)와 `core.rs`/`engine.ts`의 부위별 최대 변위**에 비례하도록 재계산한다.
- 부위별 확장 기준:
  - **얼굴·앞머리**: 이마와 양옆 두피 `fillMask`가 앞머리/모자 아래까지 연속 연결되도록 확장.
  - **턱·목**: `neck`의 `fillMask`가 `clothes` 옷깃 뒤 3px를 넘어 고개·몸통 반대 이동 최대 변위(`angle_x/y/z` + `body_angle` + `breath`) 이상 아래·양옆으로 연결되도록 확장하고, 턱 아래 상단도 고개 숙임·들림에 맞춰 여유분을 둔다.
  - **눈·눈꺼풀**: `eye*_white`·`eye*_iris`의 가려진 상단·측면 영역을 눈썹/눈꺼풀 아래까지 확장.
  - **옆머리·뒷머리·얼굴**: `hair_side_L/R`과 `hair_front`의 모자/핀 뒤 뿌리 영역, `hair_side`↔`hair_front` 및 `hair_back`↔`neck`/`clothes`/`body` 언더랩을 `hair_sway_profile` 최대 흔들림 변위 이상으로 확장.
  - **의상·목**: `clothes`의 손(`clothes_hands`)·외투·머리카락 뒤 영역을 단순 `3px` 테두리가 아니라 가려진 연결 몸통·칼라까지 채움.

완료: `1024px+` 원화에서 고개·목 반대 방향 이동 및 머리카락 최대 흔들림 포즈를 취해도 목-옷깃, 얼굴-목, 앞머리-옆머리, 옆머리-뒷머리 사이에 빈 배경/구멍이 노출되지 않는다. (2026-11-18 기준 이 완료 조건은 Windows에서 확인되지 않았다.)

## T13. 이음새 계약(`SeamGraph`) · 노출 맵(`ExposureMap`) · 이음새 결합 변형

선행: T8. 주요 파일: `src-tauri/src/core.rs`, `src/engine.ts`, `src-tauri/src/analysis/templates.rs`, `src/types.ts`, `src/rig/evaluate.ts`. 신규 모듈 제안: `src-tauri/src/rig/seams.rs`(또는 `core.rs` 내 분리 모듈).

목적: 여유분·숨은 영역 생성·노출 평가·T12 검사가 공유하는 **단일 이음새 기준**을 만든다. 손으로 옮긴 변형 상수를 없앤다.

상태 (2026-11-18):

- **T13a 구현 · `cargo test` 43/43, `npm test` 42/42, `tsc` 통과 · Windows 원화 모션 `미검증`** (아래 "작업"의 앞 세 항목과 완료 조건 (1)·(2)·(4) 일부).
  - **이음새 계약**: `src-tauri/src/rig/seams.rs` `extract_seam_graph`가 상하 순서 레이어의 가시 마스크에서 4-인접 경계를 공유하는 모든 쌍을 `SeamContract { upper, lower, upperRole, lowerRole, boundary(폴리라인), coupling: None }`으로 추출한다. 역할은 `core::infer_part_role`이며 `hair_front_2`·`hair_side_L_2`·`hair_back_3`·액세서리가 고정 18개 표 밖에서도 들어온다. 프로젝트에 저장하지 않고 합성 때마다 다시 계산한다. `coupling`은 T13b 자리다.
  - **포즈 포락선**: `src/rig/pose-envelope.json` 94포즈(휴지 1, 각 축 극값 38, 머리/몸 반대 14·같은 방향 8, 머리카락 위상 부호조합 8·120° 3상 6, 머리+몸+머리카락 결합 8, 시선/눈 5, 눈썹 4, 입 2). Rust는 `include_str!`로, TS는 `src/rig/poseEnvelope.ts`로 같은 파일을 읽는다. 범위가 `PARAM_DEFS`와 같고 모든 극값이 포함되는지(TS), 미지 키·범위 밖 값 거부(Rust), Rust `Pose::default()` 병합 결과와 TS `REST` 병합 결과의 동일성(공유 fixture `tests/fixtures/seam-envelope-parity.json`)을 테스트한다.
  - **수치 여유분**: `seam_requirements`가 이음새 경계점 b마다 실제 `core::deform`으로 상위 경계가 놓이는 위치 `yu = deform(upper)(b)`에 하위 레이어가 보여 줄 휴지 좌표 `x_l = deform(lower)⁻¹(yu)`(고정점 역변환, 수렴 실패 시 `b + r`)를 구한 뒤 `b → x_l` 노출 띠를 1px 간격으로 걸으며, 지원되는 표본(전경이면서 휴지 소유자가 하위이거나 그보다 위)의 하위 가시 마스크 바깥 거리 최댓값을 깊이로 취해 `ceil(깊이 × 1.25 + 2px)`을 필요 언더랩으로 쓴다. 띠 전체에 지원 표본이 없을 때만 `unsupportedSamples`로 센다. 띠 정의와 지원 판정은 `walk_exposed_band` 헬퍼 하나를 요구량 계산과 커버리지 검사가 함께 쓴다(리뷰 수정: 처음 구현은 끝점 `b + r` 한 점만 보고 끝점이 배경이면 표본을 버려, 자기 폭보다 크게 물러나는 얇은 상위 띠 아래를 놓쳤다. 회귀 테스트 `thin_upper_strip_moving_past_its_width_still_requires_underlap_over_the_strip`). 안전 계수는 `deform` 계수가 아니다. `templates.rs` `apply_motion_proportional_underlaps`는 이 값을 상위 레이어별 반경으로 쓰고(이음새가 없는 쌍만 하위 최댓값, 하위에 이음새가 전혀 없으면 `part_overlap_margins` 폴백), 맨해튼 팽창에는 `×√2`를 적용한다. 고정 px 상한(48~144)은 머리 높이 1개 분량의 이상치 상한으로 바꿨다. 이 경로에 `deform` 계수 복제는 없다(`deform` 변위장을 k배 하면 상대 변위가 정확히 k배가 되는 테스트, 주입 변형 평행이동 t에 대해 깊이 ≈ t인 테스트).
  - **역할 기반 적용**: `templates.rs` 적용부의 ID 분기(`idx_by_id("face")`, `starts_with("hair_side")` 등)를 역할로 바꿨다. 역할의 기준 레이어는 그 역할의 가장 아래 레이어(`face` 아래 `face_detail`)다. 머리 착용물은 `Hat` 또는 `deform`이 머리카락 흔들림에 반응하는 `Accessory`(ID가 아니라 `deform` 탐침)로 판정한다. 눈 상자 좌우는 레이어 중심 위치로 고른다.
  - **동작 변경**: 얼굴 기준 레이어의 숨은 영역이 이제 눈·입 레이어 아래도 이음새 요구량만큼 채운다. 변경 전 1024px 합성 fixture에서 눈·얼굴 이음새 배경 노출 42건이 나왔고, 변경 후 0건이다. 의상 기준 레이어는 `hands`/`hands_*`(역할 `hands`) 아래도 채운다.
  - **커버리지 검사**: `check_seam_coverage`가 경계점 × 포락선 포즈마다 상위 경계가 움직여 드러나는 띠(b에서 하위 변형의 역상까지)를 하위 유효 마스크(`mask ∪ fillMask`)가 덮는지 검사하고, 못 덮으면 다른 레이어(변형 역상)가 덮는지까지 확인해 `lowerMisses`(계약 위반)와 `holes`(배경 노출)를 위치·포즈와 함께 보고한다. 1024px 합성 fixture(가변 머리카락 포함 23개 레이어, 이음새 55개 · 경계점 4,688개 중 1/2 표본 2,355개 × 94포즈 = 221,370 검사): `holes` 0, `lowerMisses` 3,742(모두 다른 레이어가 덮음; 대부분 어깨 밖으로 늘어진 옆머리 아래를 `clothes`가 덮지 않는 경우). 수치표는 [validation.md](validation.md) T13a 절.
  - TS는 숨은 영역 고급 합성을 하지 않으므로 이음새 그래프를 두지 않는다. 대신 포락선 표와 `maxSeamRelativeDisplacement`(같은 의미)를 두고, Rust/TS `deform`의 포락선 전체 상대 변위가 14개 역할 쌍에서 `1e-6` 안으로 같음을 fixture로 확인한다. `partOverlapMargins`/`part_overlap_margins`·`recommendedFillRadius`/`recommended_fill_radius`는 랜드마크만 있을 때의 폴백(수동 보정 반경)으로 남는다.
  - **T13b(`ExposureMap`)에서 노출 기준으로 처리할 미해결 항목**: 커버리지 `lowerMisses` 중 앞머리가 눈썹·윗눈꺼풀 위에서 움직이는 경우(`hair_front`/`browR` 63건, `hair_front`/`browL` 81건, `hair_front`/`eyeR_upper` 26건, `hair_front`/`eyeL_upper` 29건, `hair_front_2`/`eyeR_upper` 44건)는 배경 구멍은 아니지만, 눈썹·눈꺼풀에 숨은 영역이 없어 그 자리에 얼굴 피부가 보이는 상태다. 이 이음새들의 측정 요구량(눈썹 31–32px, 윗눈꺼풀 54–58px)은 계산되지만 `templates.rs`에 `Brow`/눈꺼풀을 하위로 받는 확장 블록이 없어 **쓰이지 않는다**. 피부가 보이는 것이 허용 가능한지, 눈썹·눈꺼풀 숨은 영역을 만들지는 노출 빈도·깊이를 기준으로 T13b에서 판단한다.
  - 남은 제한: (a) 깊이는 경계점마다 하위 역변환 1개 띠로 측정하며 ArtMesh 삼각형 보간을 렌더링해 검사하지 않는다. (b) 포락선에 사용자 눈·입 모양 조정(`ShapeDeformInput`)은 넣지 않았다. (c) `deform` 자체의 ID 분기와 눈 흰자/홍채 구분(ID 접미사)은 그대로다. (d) 실제 원화 3종·Windows 앱 모션 검증 없음(`미검증`). (e) 노출 맵·결합 변형·CLI/오버레이 출력은 T13b.
- **T13b 구현(리뷰 수정 반영) · `cargo test` 49/49, `npm test` 43/43, `tsc` 통과, `cargo clippy --all-targets -D warnings` 통과 · 원화 3종 CLI 결합 전/후 수치 기록 · Windows 앱 모션·오버레이 GUI `미검증`** (아래 "작업"의 노출 맵·결합 변형·출력 항목과 완료 조건 (3)·(4)). 수치표는 [validation.md](validation.md) T13b 절.
  - **결합 변형**(`core::deform_with_shapes` / `engine.ts` `deform`, 같은 수식): 각 레이어의 기존 변형장을 `own(x)`(= `deform_uncoupled`)로 두고 이음새 근처에서 상대 변형장 쪽으로 섞는다. `coupled(x) = own(x) + c(x)·(partner(x) − own(x))`. `c`는 이음새 선에서 최대, 감쇠 거리에서 정확히 0(smoothstep)이라 감쇠 거리 밖은 결합 전과 **포즈마다 같은 위치**다. 파라미터 범위·`PARAM_DEFS`·각도·흔들림 계수는 바꾸지 않았다. 결합 분류는 역할 기반이다(`infer_part_role`/`inferPartRole`이 `neck`이면 목, `body`·`clothes`이면 옷깃, 머리카락은 기존 머리카락 판정).
    - 목 상단↔머리(`NeckHead`): 목의 `c = 1 − smoothstep(chin_v, chin_v + 0.06·hh, v)`, 상대장은 `face` 변형장(1024 fixture 26px). 턱선과 그 위에서 목이 머리 회전을 100% 따른다(기존 0.78 감쇠). 리뷰 후 0.12·hh → 0.06·hh로 줄였다: 원화 Rritteang/Sutteang은 옷깃 선이 턱 아래 약 0.09·hh에 있어 0.12·hh 감쇠에서는 목이 옷깃 높이까지 머리를 따라가 `clothes`/`neck` 상대 변위가 71.8→81.4, 63.7→73.3px로 커졌고, 0.06·hh에서는 71.8→72.3, 63.7→65.8px다.
    - 목 하단↔몸통(`Collar`, 목 쪽): 목은 `c = smoothstep(chin_v, chin_v + 0.42·hh, v)`로 `body` 변형장 쪽으로 간다(0.42·hh는 기존 목 가중치가 쓰는 같은 상수 `NECK_SPAN_HH`, 1024 fixture 185px).
    - 옷깃↔목 하단(`Collar`, 옷 쪽): 몸통/의상(`body`·`clothes` 역할, `hands` 제외)은 **목 하단 장**(비결합 목을 같은 `smoothstep` 가중치로 몸통 쪽으로 섞은 장, 목 상단↔머리 항 없음) 쪽으로 `c = column(|u|) · smoothstep(chin_v, chin_v + 0.42·hh, v)`, `column = 1 − smoothstep(0.35·eye_dist, 0.60·eye_dist, |u|)`. 턱 바로 아래 옷깃은 가중치가 0에 가까워 몸통 장을 유지하고 머리와 함께 돌지 않는다(리뷰 수정: 처음 구현은 옷깃 열이 결합된 목 장 전체를 따라가 턱 밑 옷깃이 머리 회전을 물려받았고, Rritteang `face`/`clothes` 구멍 0→12가 생겼다 → 수정 후 0→0). 열 밖(어깨)·`chin_v + 0.42·hh` 아래(몸통 중심)는 그대로다.
    - 머리카락 뿌리↔두피(`HairRoot`): 머리카락 레이어는 흔들림 뿌리(`hair_sway_profile` 루트)에서 `0.25·hh` 띠 안에서 `face` 변형장 쪽으로 `c = 1 − smoothstep(0, 0.25, t)`. 앞머리·옆머리·뒷머리 끝은 띠 밖이다.
    - `SeamContract.coupling`은 `annotate_seam_couplings`가 `{kind, upperWeight, lowerWeight, falloffPx}`로 채운다(가중치는 `deform`과 같은 `core::seam_coupling_weights`에서 읽음). 프로젝트에 저장하지 않는다.
    - 동등성: 공유 fixture `tests/fixtures/seam-envelope-parity.json`에 결합/비결합 상대 변위(18개 점 집합), 먼 기준점 17개 최대 변위, 결합 가중치 10개 표본을 넣어 Rust(`1e-9`)와 TS(`1e-6`, 가중치 `1e-9`)가 같은 값을 낸다. TS는 명시 역할 `neck` 레이어가 목 결합을 받는지도 검사한다.
  - **숨은 영역은 결합으로 줄지 않는다**(코디네이터 결정): 런타임 `deform`은 결합을 쓰지만 숨은 영역(언더랩) 생성은 `seams::hidden_area_seam_requirements`가 이음새마다 결합/비결합(`with_seam_coupling(false, …)`) 요구량을 둘 다 재서 **큰 값**을 `SeamMarginTable`에 넣는다. 두 값과 채택된 쪽(`coupled`/`uncoupled`/`equal`)을 `SeamRequirement`·CLI `stats.json` `seams[]`에 남긴다. 근거: Cubism에서는 디포머가 독립적으로 움직이므로 결합 없이도 틈이 없어야 하고, PSD 인계용 연속성을 유지해야 한다. 1024 fixture에서 모든 레이어의 숨은 텍셀이 결합 전 집합을 포함함을 테스트로 고정했다(목 32,441 → 32,441px, 전체 591,686 → 591,686px). 원화도 결합 전보다 줄지 않는다(Himikan 408,423 → 408,423, Rritteang 1,588,056 → 1,591,612, Sutteang 1,125,101 → 1,128,338px).
  - 결합 전/후 측정은 스레드 로컬 스위치 `core::with_seam_coupling(false, …)`와 CLI `--uncoupled`로 **전 파이프라인**(숨은 영역 합성·요구량·노출 맵)을 비결합 `deform`으로 돌려 비교한다. 노출 맵·커버리지는 결합 런타임 기준이다.
  - **노출 맵**(`src-tauri/src/rig/exposure.rs`): 공유 포락선 94포즈마다 각 레이어의 ArtMesh(`core::art_mesh_for_part`, `build_rig`/CLI와 같은 메쉬)를 실제 `deform`으로 변형해 아래에서 위로 삼각형 무게중심 보간 래스터화(CLI/앱 삼각형 경로와 같은 픽셀 중심 +0.5·원본 텍셀 floor)하고, `render.ts` 클리핑(홍채→흰자, `face`에 숨은 영역이 있으면 `face_detail`·입→`face`)을 적용한다. 출력 픽셀의 최상위 불투명(alpha>127) 텍셀이 숨은 텍셀(`fillMask>0`, 가시 `mask` 밖)이면 그 포즈에 노출된 것으로 센다. 파츠별 숨은 면적·노출 면적·노출 빈도 평균/최대·최대/p95 노출 깊이(가시 마스크로부터 chamfer 거리, 가시 픽셀이 없는 레이어는 `null`)·휴지 노출을 낸다. 노출되지 않는 숨은 영역은 `unexposedHiddenPx`로 보고만 하고 지우지 않는다.
    - 구멍(래스터): 어떤 레이어도 덮지 않고 캔버스 가장자리와 이어지지 않은(실루엣 안에 갇힌) 배경 픽셀, 휴지 포즈에서 이미 갇혀 있던 픽셀 제외. 바깥으로 열린 이음새 틈은 이 수치에 들어가지 않으므로 이음새 커버리지 `holes`가 기준이다. 알려진 오탐: 머리카락 끝 사이의 자연스러운 배경이 흔들림 중 다른 가닥·몸통에 갇히면 구멍으로 센다(히트맵 자홍색 가시 모양).
  - **출력**: CLI `stats.json`에 `seamCoupling`, `exposure`(위 요약 전체), `seamCoverage`(`checks`/`lowerMisses`/`holes`/위반 16건), `seams`(이음새별 결합·상대 변위·깊이·결합/비결합/채택 언더랩·`lowerMisses`·`holes`·구멍 포즈 그룹·최다 구멍 포즈)를 추가하고 `exposure.png`(어둡게 한 원화 위 히트맵: 노랑→빨강 노출 빈도, 옅은 파랑 미노출 숨은 영역, 자홍 구멍)를 쓴다. 앱 고급 탭(파츠 패널 표시 옵션)에 `노출 빈도 히트맵 (T13b)` 토글을 추가했다. Tauri 명령 `compute_exposure_map`(합성 순서 파츠 → 요약·이음새 `holes`/`lowerMisses`·투명 히트맵 PNG)을 쓰며, 브라우저 대체 경로에서는 계산하지 않고 안내 메시지만 띄운다. 파츠 배열이 바뀌면 다시 계산한다.
  - **앞머리 아래 눈썹·윗눈꺼풀**(T13a 미해결 항목) → **추가함**. `templates.rs` 5b 블록: 역할 `Brow`와 `Eye` 중 `_upper` 레이어가 머리카락/머리 착용물 아래에 있을 때, 그 이음새의 측정 요구량(`table.need`, 폴백 없음)만큼, 가시 획에 맞춘 이차 중심선 `v_c(u)` ± 중앙값 반두께 띠로 숨은 영역을 만든다(덩어리 팽창이 아니라 획 연장). 근거(1024 fixture, 블록 끔→켬): 추가 영역 379–1,076px 중 포락선에서 드러나는 픽셀 browR 136·browL 199·eyeR_upper 152·eyeL_upper 12px, 최대 노출 빈도 0.16–0.72, 최대 노출 깊이 14.7–68.4px. 블록이 없으면 이 자리에 얼굴 피부가 드러난다. 원화 3종 CLI에서도 눈썹·윗눈꺼풀 숨은 영역 노출 빈도 최대 0.29–1.0, 깊이 11–72px.
    - 이 이음새들의 커버리지 `lowerMisses`(browR 63, browL 81, eyeR_upper 70, eyeL_upper 29)는 블록 전후 같다. 진단 결과 남은 위반 표본은 획 중심선에서 8–20px 떨어진 위치(예: `browRY=-1`에서 눈썹 위 이마, `eyeR=0`에서 눈꺼풀 위)로, 그 자리는 피부가 맞다. T13a 커버리지 계약("하위 레이어가 노출 띠 전체를 덮는다")은 가는 획 레이어에는 맞지 않으므로 이 수치는 결함 수가 아니다(T12에서 획 레이어용 판정으로 분리 필요).
  - **결합 결과(1024 fixture)**: `face`/`neck` 상대 변위 9.2→0.0px(결합 요구량 2px, 채택 15px = 비결합), `clothes`/`neck` 45.0→16.4px(결합 19px, 채택 36px = 비결합), `clothes`/`hair_back` 103.1→97.1px. 부수 효과로 `neck`/`hair_back` 59.1→61.2px(요구량 62→75px, 결합 쪽 채택). 목 노출 3,587→986px, 최대 노출 깊이 36.5→23.7px. 커버리지 `holes` 0→0, `lowerMisses` 3,742→3,734.
  - 남은 제한: (a) 원화 이음새 커버리지 `holes`가 0이 아니다(Himikan 52, Rritteang 11,907, Sutteang 1,974 — 결합 전후 동일, 결합 전부터 있던 것). 원화별 상위 이음새와 추정 원인은 [validation.md](validation.md) T13b 절 표(T9/T11 입력). (b) 원화 `clothes`/`neck`은 옷깃 선이 목 상단 감쇠 안쪽(턱 아래 ≈0.09·hh)에 있어 결합 후 상대 변위가 조금 **늘었다**(Rritteang 71.8→72.3, Sutteang 63.7→65.8px; 구멍 0→0, `lowerMisses`는 625→537, 540→484로 감소, 요구량은 결합 쪽 117/102px 채택). 옷깃 선 위치를 랜드마크로 알 수 없어서이며, 옷깃 선을 이음새 기하에서 읽어 목 하단 범위를 정하는 것은 후속 과제다. (c) 래스터 구멍은 갇힌 배경만 세며 머리카락 끝 사이 자연 배경 오탐이 있다. (d) 머리카락 뿌리 결합은 1024 fixture와 원화의 이음새 경계가 대부분 뿌리 띠 밖이라 해당 이음새 수치가 거의 바뀌지 않는다(뿌리 띠 표본 4.22→3.47px). (e) 노출 맵은 사용자 눈·입 모양 조정(`ShapeDeformInput`)과 물리 흔들림을 포함하지 않는다. (f) Windows 앱에서 결합 변형 모션과 히트맵 오버레이를 실제로 확인하지 않았다(`미검증`). (g) 노출 영역 원본감(⑥)은 측정하지 않았다(T14).

작업:

- **이음새 계약**: 4단계 적층 결과에서 상하 관계가 있는 파츠 쌍을 `SeamContract { upper, lower, boundary(가시 경계 폴리라인), coupling }`로 추출한다. 파츠는 ID가 아니라 역할(`role`)로 식별하며 가변 머리카락·액세서리를 포함한다. 프로젝트에 저장할 필요가 없는 파생 데이터로 두고, 사용자가 수정·승인한 마스크가 바뀌면 다시 계산한다.
- **포즈 포락선**: `PARAM_DEFS` 정의 범위 전체(축소 금지)의 각 축 극값, 머리/몸 반대 방향 조합, 머리카락 흔들림 위상(±1과 위상차)으로 구성한 결정적 샘플 포즈 집합을 정의한다. 샘플 집합은 Rust/TS가 공유하는 데이터(상수 표)로 둔다.
- **수치 여유분**: 각 이음새 경계점을 `deform(upper)`와 `deform(lower)`로 변형해 상대 변위의 최댓값을 구하고, 안전 계수를 더해 이음새별 필요 언더랩으로 쓴다. `PartOverlapMargins`는 랜드마크만 있고 이음새가 없을 때의 폴백으로 격하한다.
- **노출 맵**: 포락선 샘플 포즈마다 렌더 순서·클리핑을 적용해 각 파츠의 숨은 픽셀(`fillMask`) 중 최상위로 드러나는 픽셀을 누적한다. 파츠별 `노출 빈도`(0..1)와 `최대 노출 깊이`(px, 가시 경계로부터 거리)를 산출한다. 노출되지 않는 숨은 영역은 품질 대상에서 제외하되 PSD 인계용 연속성은 유지한다.
- **결합 변형**: 이음새 양쪽의 변형장이 이음새 근처에서 연속되도록 결합 가중치를 정의한다(머리카락 뿌리↔두피, 목 상단↔머리 회전 감쇠 추종, 옷깃↔몸통). **최대 각도와 파라미터 범위는 바꾸지 않는다.** `core.rs`와 `engine.ts`를 같은 수식으로 갱신하고 동등성 테스트를 확장한다.
- 노출 맵을 CLI `stats.json`과 고급 화면 오버레이(노출 빈도 히트맵)로 출력한다.

완료: (1) 여유분 산출에 `deform` 계수의 수작업 복제가 없고, `deform` 계수를 바꾸면 테스트가 여유분 재계산을 확인한다. (2) 모든 이음새 경계점 × 포락선 포즈에서 하위 파츠의 변형된 유효 마스크가 상위 파츠의 변형된 가시 경계 밴드를 덮는다(커버리지 위반 0 또는 위반 위치 보고). (3) 결합 변형 전후 노출 면적·최대 노출 깊이를 원화 3종에서 기록한다. (4) Rust/TS 동일 입력 동일 결과.

## T14. 숨은 영역 원본감 평가 하네스

선행: T13(노출 맵). 주요 파일: `src-tauri/src/bin/flat2rig-cli.rs`, `tools/evaluation/`, `docs/validation.md`. Python은 평가·리포트에만 사용한다(AGENTS.md 4절).

목적: "원본처럼 보이는가"를 측정 가능한 수치로 바꾼다. **합성기 개선(T9·T15·T16) 전에 현재 조화 보간 합성기의 기준선을 먼저 기록한다.**

상태 (2026-11-18): **구현 · 기준선 기록 · `cargo test` 56/56, `cargo clippy --all-targets -D warnings`, `npm test` 43/43, `tsc` 통과 · 임계값 미정(판정 없음) · Windows 앱 `미검증`**. 수치·정의·제한은 [validation.md](validation.md) T14 절.

- **평가 모듈** `src-tauri/src/rig/fidelity.rs`(`t14-v1`): ΔE2000(Sharma 2005 표 21쌍 1e-4 검증)·팔레트 군집 일치·이음새 단차(그래디언트 불연속)·선화 끊김·국소 분산 질감 차를 **노출 밴드 안에서만** 계산하고, 각 지표에 노출 빈도 가중값·표본 수·노출 면적을 함께 둔다. 숨은 영역을 줄여 좋아지는 지표는 없다.
- **정답 비교(Himikan)**: `tools/evaluation/himikan-layer-map.v1.json`(대응 21파츠, 정답 없음 3파츠, 제외 레이어 10장과 사유)와 `tools/evaluation/himikan_truth.py`(평가 전용 Python)가 PSD 레이어를 CLI 입력 그리드(683×1024, 면적 매핑)로 옮겨 `artifacts/t14/himikan-truth/`(Git 제외)에 쓴다. 왕복 검증: 재합성 vs 입력 ΔE00 평균 0.30 / p95 1.38, 레이어 무게중심 최대 0.17px, L/R 오류 0. 노출 밴드 = T13b `ExposureMap`이 드러낸 숨은 텍셀.
- **자기 지도 홀드아웃(원화 3종)**: 이음새마다 하위 파츠 가시 픽셀 중 상위 파츠로부터 `maxExposureDepthPx` 이내 밴드를 `templates::with_eval_holdout`(스레드 로컬, 평가 전용)로 숨은 텍셀과 같은 분기에 넣어 다시 합성한다. 분할은 제품 경로 그대로(`masksIdentical`·`fillMasksIdentical` 세 원화 모두 `true`). 래퍼가 없으면 합성 경로는 바이트 단위로 같다(단위 테스트 + HEAD 대비 원화 3종 CLI 출력 34/34 파일 동일).
- **기준선 요약**(정답 비교 / 홀드아웃, ΔE00 평균 / p95): Himikan 정답 `face` 2.34 / 5.29, `clothes` 2.98 / 14.38, `hair_back` 6.67 / 26.28(선화 끊김 129/129), `eyeR/L_iris` 13.42 / 10.66 평균, `eyeR/L_upper` 38.57 / 33.82 평균. 홀드아웃 `face` 0.81(Himikan)·2.77(Sutteang), `clothes` 11.29(Himikan, σL* 0.09 vs 4.24)·7.66(Sutteang), 홍채 24–35. 육안으로 가장 나쁜 것: Himikan 홀드아웃 `clothes`(칼라 무늬 → 회색 단색), `clothes_inner`(덮는 머리색 복사, ΔE 36.87), 정답 `hair_back`(선·결 소실 — ΔE 평균은 작아 단일 ΔE 판정 부적합).
- **T16 착수 조건**: 미충족(판단 불가) — T9·T15 이전이고 `fillKind` 분류가 없어 `texture`/`semantic` 밴드를 나눌 수 없다. 현 기준선의 질감 밴드는 육안으로 원화와 구분된다(σL* 합성/정답 0.09/4.24, 0.15/3.34, 3.43/6.61).
- 남은 제한: 이음새 최대 깊이를 폭으로 쓰면 Rritteang·Sutteang 일부 파츠가 통째로 홀드아웃되어(`wholeLayerHeldOut`) 이음새 밴드 대리가 아니다(별도 표). 밴드를 한 번에 홀드아웃한다. 증거 마스크는 원본 그대로. 정답 그리드 리샘플 오차 바닥값. 노출 맵의 눈·입 모양 조정·물리 흔들림 미포함. 임계값은 T9 이후 기준선 대비 개선과 육안 판정을 대조해 정한다.

작업:

- **정답 비교 세트**: 참고 PSD(`Himikan`)의 레이어를 합성한 평면 이미지를 입력으로 실행하고, 각 파츠의 생성 숨은 텍스처를 실제 PSD 레이어의 가려진 픽셀과 비교한다. 레이어↔파츠 대응표는 수동으로 고정하고 버전을 붙인다. 참고 PSD는 평가에만 쓰며 배포 자산으로 쓰지 않는다. 추가 레이어 PSD를 확보하면 같은 절차로 넣는다(권리 확인).
- **자기 지도 홀드아웃**: 정답 레이어가 없는 원화에서는 파츠의 보이는 영역 중 이음새에 인접한 밴드(폭 = 해당 이음새의 최대 노출 깊이)를 가리고, 숨은 영역과 같은 경로로 합성한 뒤 원래 픽셀과 비교한다. 홀드아웃은 평가 전용이며 결과 프로젝트에 반영하지 않는다.
- **지표(노출 밴드 안에서만 계산)**: ΔE2000 평균·p95, 파츠 팔레트 군집 일치율, 이음새를 가로지르는 그래디언트 불연속, 경계를 지나는 선화 획의 끊김 수, 질감 통계 차이(국소 분산). 노출 빈도로 가중한 값도 함께 기록한다.
- 결과를 CLI `stats.json`의 별도 키와 `docs/validation.md`의 별도 절에 기록하고, 비교 이미지(정답 / 합성 / 차이)를 `artifacts/`에 저장한다.

완료: 원화 3종 + 참고 PSD에서 현 합성기의 기준선 수치와 비교 이미지가 남는다. 임계값은 기준선과 육안 판정을 대조해 정하고 근거를 기록한다. 근거 없는 백분율이나 단일 종합 점수를 품질 보증으로 표시하지 않는다.

## T9. 경계 후광 제거 · 내측 시드 국소 색상 필드 · 이중 선화 차단

선행: T8, T13(노출 맵), T14(기준선). 주요 파일: `src-tauri/src/analysis/templates.rs`, `src-tauri/src/core.rs`, `src/engine.ts`.

상태 (2026-11-18): **구현 · 부분 충족 · `cargo test` 63/63, `cargo clippy --all-targets -D warnings`, `npm test` 45/45, `tsc` 통과 · Windows 앱 `미검증`**. 수치·이미지·판정은 [validation.md](validation.md) T9 절.

- **신규 모듈** `src-tauri/src/analysis/region_fill.rs`(`t9-v1`): 내측 시드(가시 알파 ≥128, 가시 경계에서 2px 침식, 레이어 중앙 L* − 25 이하이면서 2px 열림 연산에 사라지는 가는 획 = 선화 제외, 다른 부위 증거·홀드아웃 제외) → 영역 유형 분류 → `flat/cel` 팔레트 레벨셋 필드 → 경계 림 디컨태미네이션. 임계값은 모듈 상수와 문서 주석에 명시.
- **영역 유형**(`fillRegion`, 출처 `fillKind`와 별도 필드): 역할 기반 `semantic`(홍채·입안)·`line`(눈썹·눈꺼풀), 그 외 숨은 영역에서 `max(12, min(48, 0.06·hh))`px 이내 시드 통계로 `line`(선화 비율 ≥ 0.30 또는 2px 침식 후 남는 비율 < 0.15) → `texture`(5×5 국소 σL* 중앙값 ≥ 3.0) → `flat_cel`. 노출 맵(`ExposureMap`)은 합성 단계에서 아직 없으므로 숨은 영역 인접 시드를 노출 밴드의 대리로 쓴다(제한).
- **`flat/cel` 팔레트 필드**: 밴드 시드 k-means(≤4, ΔE00 < 6 병합, 3% 미만 제거). 시드의 75% 이상이 군집 중심에 붙어 있으면(ρ = d1/(d1+d2) < 0.15) 셀 채색으로 보고 스냅: 군집 지시 함수를 조화 보간해 argmax 레벨셋으로 군집을 고르고, 그 군집 시드만의 국소 조화 필드 색을 쓴다(군집 내 명암 유지). 그 외(그라데이션 채색)는 스냅을 끄고 전체 시드 국소 필드. 자기 레이어 시드가 숨은 텍셀의 10% 미만이면(작은 가시 조각을 큰 숨은 영역으로 외삽하면 줄무늬가 생김 — Rritteang 목에서 확인) 기존 부위 공용 필드를 유지.
- **적용 범위**: 목·몸통·의상·착용물(`hat`·`acc_*`·`clothes_*`)은 자기 시드 필드(목·몸통은 얼굴 피부 + 그린 그림자 대신 자기 그림자 연장, 목·몸통 시드는 머리카락 증거와 피부 휘도 55% 미만 제외), 얼굴·머리카락은 스냅될 때만 자기(머리카락은 머리카락 전 레이어) 시드 팔레트, 아니면 기존 공용 필드(측정상 자기 시드 국소 필드가 얼굴 정답 ΔE 2.34→3.26으로 나빠져 되돌림). 착용물 숨은 텍셀은 더 이상 그 위치 원본 픽셀(= 덮는 레이어 색)을 복사하지 않는다. 눈·입·눈썹 숨은 영역 합성은 그대로(T10).
- **이음새 오버레이**(리뷰 수정): 하위 림에서 지우는 상위 외곽선 절반·상위 쪽 혼합·얼굴 잔여 선화는 원래 색을 상위 레이어 텍스처에, 그 픽셀을 상위 `fillMask`에 넣는다(제품 분할·원본으로 텍스처 단계 전에 한 번 계획 → 홀드아웃 불변). 정지 렌더 이음새 외곽선 ΔE00 Himikan 2.52 → 2.56, Rritteang 2.56 → 1.00, Sutteang 2.62 → 0.46; 모션 크롭에서 이중 선화 없음. `rig/exposure.rs`는 더 아래 레이어가 가시인 픽셀 위의 `fillMask`를 `overlayPx`로 따로 세고 숨은 텍셀에서 뺀다. CLI가 `owner.png`(정지 포즈 가시 소유자)를 쓴다.
- **경계 림 디컨태미네이션**(`flat_cel` 레이어만, `mask` 불변·텍스처 색만): 가시 최외곽 2px에서 배경 쪽은 F→배경색(불투명 입력은 배경 중앙값, 투명 입력은 흰색) 혼합선 위 픽셀 → F, 상위 레이어 쪽은 F보다 L* 20 이상 어두운 선화를 상위 레이어가 3px 안에 비슷한 어두운 픽셀로 갖고 있을 때만 제거(아니면 정지 포즈에서 선이 사라지므로 유지), 하위 레이어 쪽은 밝아지거나 색상이 섞인 혼합만 제거(어두운 픽셀은 이 레이어의 이음새 외곽선일 수 있어 유지). F는 혼합이면 4px 안 시드 중 색이 가장 가까운 것, 선화면 공간상 가장 가까운 시드, 4px 안에 시드가 없으면 건드리지 않음. 그 뒤에 2px 패딩.
- **얼굴 잔여 선화**(`auto` 포함): 눈·눈썹·입 증거 안의 얼굴 가시 픽셀 중 깨끗한 피부보다 L* 25 이상 어둡고 홍조/피부색이 아닌 성분이, 3px 안에서 비슷하게 어두운 특징 레이어 픽셀과 이어질 때 그 성분 전체를 국소 피부 필드로 덮는다(Rritteang 517px, Sutteang 269px, Himikan 0px).
- **수동 보완** `core::fill_occlusion`: 채움 모양(BFS 반경)은 그대로, 색은 같은 영역 유형·팔레트/국소 필드, 가시 림 디컨태미네이션 적용, 결과에 `fillRegion` 보고. TS `expandFillSeparated`(브라우저 대체)는 고급 합성 없이 `fillSynth: "diffusion"`으로 표시하고 유형은 비워 둔다(UI: `유형·미분류`, "확산 초안(브라우저/저품질)").
- **데이터 계약**: `Part.fillRegion?: "flat_cel"|"line"|"texture"|"semantic"`, `Part.fillSynth?: "palette_levelset"|"local_field"|"class_field"|"procedural"|"diffusion"|"none"`. 선택 필드라 schema v3 유지(v4 불필요): T9 이전 v3·v1·v2 프로젝트는 미분류로 읽히고, 알 수 없는 값은 `fillKind`처럼 거부한다(테스트). Rust `RegionReport`(통계·림 집계 포함)는 `propose_parts`/`fill_part_occlusion` 응답과 CLI `stats.json` `partCoverage[].fillRegion`에 실린다.
- 남은 제한: (a) 정지 렌더 차이는 배경 후광 제거와 상위 레이어 자기 림의 밝아지는 혼합 교정만 남는다(이음새 외곽선은 오버레이로 유지); 오버레이 텍셀이 상위 메쉬를 1–2px 넓혀 노출 합계가 0.3–1.0% 줄었다(숨은 텍셀 수 동일). (b) 세일러 칼라 같은 무늬·구조는 시드 통계로 복원되지 않는다(T15/T16/T11). (c) 분류는 노출 맵이 아니라 숨은 영역 인접 시드 기준. (d) 홀드아웃이 전 층인 파츠(Rritteang·Sutteang 목·몸통 등)는 변경 효과가 측정되지 않는다. (e) 임계값은 원화 3종 + Himikan으로만 확인. (f) Windows 앱 모션·UI 표시 `미검증`.

작업:

- `m_vis`의 최외곽 경계(배경 흰색·이웃 파츠 선화·옷깃 색이 반투명하게 섞인 `1~2px` 림)가 `orig_rgb` 그대로 복사되고 `pad_texture_rgb`로 바깥에 번지는 문제를 막기 위해, 경계 혼입 픽셀을 침식 내측 시드 기반 `build_color_field` 색상으로 디컨태미네이션한 뒤 2px 패딩을 수행한다.
- `face` 텍스처 합성(`templates.rs:5874-5902`)에서 기본 `auto` 모드일 때도 눈·눈썹·입 경계 잔상(`is_hole_feature`)이 `face` 텍스처에 남지 않도록 내측 피부 색 필드로 덮어 모션 시 이중 선화를 차단한다.
- 단일 평균색이 아니라 명암·음영 변화가 있는 영역(이마·턱 밑 목 그림자·머리카락 명암·의상 주름)은 내측 시드 기반 국소 색상 필드(`build_color_field` 및 수동 `fill_occlusion` / `expandFillSeparated` 개선)로 연장한다.
- **(2026-11-18 추가) 영역 유형 분류**: 각 파츠의 노출 밴드(T13)를 내측 시드의 통계로 `flat/cel`·`line`·`texture`·`semantic`으로 분류해 `fillKind`에 기록한다. 기존 값(`none`/`neighbor`/`external`/`template`)은 합성 *출처*이므로 유형과 별도 필드로 두거나 하위 호환 마이그레이션을 정의한다(schema v3 → 필요 시 v4, 구버전 읽기 유지).
- **(2026-11-18 추가) `flat/cel` 팔레트 필드**: 파츠 내측 시드에서 팔레트 군집(기본·그림자·하이라이트, 보통 2~4색)을 추출한다. 조화 보간 결과를 가장 가까운 군집으로 스냅하고, 그림자 경계는 레벨셋으로 연장해 그라데이션으로 뭉개지지 않게 한다. 원화가 그라데이션 채색이면 스냅을 끈다(군집 분산으로 판정).
- 숨은 영역 고급 합성은 Rust에만 구현한다. 브라우저 대체 경로(`engine.ts` 확산 초안)는 유지하되 결과의 `fillKind`·출처로 구분해 품질이 다름을 표시한다.

완료: 기본 포즈와 회전·표정 포즈에서 턱/손/옷깃/눈꺼풀 경계의 반투명 흰 테두리, 목 상단 밝은 얼룩, 얼굴 아래 눈·입 잔여 선화가 제거된다. T14 지표에서 `flat/cel` 노출 밴드의 팔레트 일치율과 ΔE2000이 기준선보다 개선되고 수치가 기록된다.

## T10. 눈·입 실루엣 클리핑 밀폐 및 변형 정합

선행: T9. 주요 파일: `src/rig/render.ts`, `src/rig/glRenderer.ts`, `src-tauri/src/core.rs`, `src/engine.ts`, `src/rig/shapes.ts`.

상태 (2026-11-18, 리뷰 수정 반영): **구현 · 부분 충족(누출·틈 0건 미달, 윗눈꺼풀 선 끊김 원화 3종·1024 fixture 0) · 정지 기본 포즈 합성 HEAD와 0px 차이(원화 3종) · `cargo test` 69/69, `cargo clippy --all-targets -D warnings`, `npm test` 50/50, `tsc` 통과 · Windows 앱 표시 `미검증`**. 수치·이미지·잔여 위치는 [validation.md](validation.md) T10 절.

- **단일 눈 변형장**(`core::deform_eye` / `engine.ts` `deformEye`, 같은 수식, 동등성 fixture `tests/fixtures/eye-seal-parity.json`): 한쪽 눈의 대체 레이어가 아닌 모든 레이어(흰자·홍채·윗/아랫눈꺼풀·`eyeL_*` 추가 레이어)가 머리 좌표 열마다 **하나의 세로 변형장**을 공유한다. 휴지 가시 개구부(가시 흰자 ∪ 홍채의 가장 큰 8-연결 성분)의 위·아래 선 `lash(u)`/`lower(u)`를 마스크에서 16개 열 구간으로 뽑아(`derive_eye_frames`/`deriveEyeFrames`, 이웃 구간 극값으로 보수화) `lash` 위는 윗눈꺼풀 사상, `lower` 아래는 아랫눈꺼풀 사상, 사이는 두 경계의 상을 잇는 선형 보간이다(흰자·홍채). 윗눈꺼풀 텍셀은 `lash` 아래에서 속눈썹과 함께 평행이동하고 아랫눈꺼풀 텍셀은 `lower` 위에서 아랫선과 함께 평행이동한다(눈 끝 날개가 접혀 선이 끊기지 않음). 흰자 윗변과 눈꺼풀 아랫변은 `lash`에서 같은 상을 받아 붙어 있고(피부 틈 없음), `eye=0`에서 개구부 높이가 0이 된다. 흰자·홍채 텍셀 중 개구부 밖(눈꺼풀·앞머리 아래 숨은 영역)은 눈이 움직이면(감김·눈웃음·표정 형상, 홍채는 시선 포함; `EYE_FOLD_ONSET_CLOSE` 0.05에서 완전) 눈꺼풀 경계선에 접히고, **정지 기본 포즈에서는 모든 눈 레이어가 정확히 항등**이다(Rust/TS 테스트). 감길수록 접힌 내부와 아랫눈꺼풀을 `0.01·eyeDist·close²`만큼 윗눈꺼풀 띠 안으로 올려 곡선 위 메쉬 현(chord) 조각을 가린다. 감긴 눈꺼풀은 속눈썹 쪽 `0.03·eyeDist`는 두께를 유지하고 그 위 피부만 σ(0.20–0.42, 기존 식)로 압축한다(얇아진 속눈썹이 점선으로 깨지는 것 방지). 프레임은 저장하지 않는다: Rust `Landmarks.eye_frames`(`serde(skip)`), TS `RigLandmarks.eyeFrames`(`rigLandmarks(project)` 메모)로 매번 마스크에서 다시 만든다. 마스크가 없으면 `default_eye_frame`.
- **범위·각도 불변**: `PARAM_DEFS`·시선 계수(0.045/0.025·eyeDist)·표정 곡률 계수는 그대로다. 감김선(closing line)은 눈 중심 열에서 기존 완전 감김 이음새(`eye_v + 0.022·eyeDist`)이고, 그 높이가 개구부에서 차지하는 비율 λ를 모든 열에 써서 개구부 모양을 따른다(얇은 눈 끝은 거의 안 움직임). 여기에 표정 곡률과 기존 윗눈꺼풀이 슬픔(∪)에서 추가로 받던 하강량을 더하며 `lash`보다 위로는 가지 않는다. 결과적으로 모든 표정 묶음에서 윗눈꺼풀 최대 하강량은 같거나 늘었다. 기존 식은 대체(`_sub_`) 레이어와 측정용 `core::with_legacy_eye_rig`/CLI `--legacy-eye`에만 남는다.
- **클리핑 단일 규칙**(`render.ts` `resolveClippingTargets` = Rust `exposure::default_clip_targets`): 홍채(`eye{L,R}_iris`, 번호 붙은 추가 홍채는 접미사 규칙) → 같은 쪽 `eye{L,R}_white`, 흰자에 숨은 영역이 있고 아래에 그려질 때만; `face_detail`·`mouth_*`(입 대체 레이어 포함) → `face`, 얼굴에 숨은 영역이 있을 때. 포즈·`moving`과 무관하므로 재생·정지 표정/시선 미리보기·썸네일·스냅샷/PNG 출력·GL 경로(`glRenderer.ts`는 같은 표를 받음)가 같다. 이전 TS 조건(`moving || 흰자 fill`)은 정지에서 클리핑이 꺼지거나, 흰자 fill이 없을 때 재생 중 가시 홍채를 지웠다. 프로필 `clippingTargets` 항목도 같은 조건으로만 쓴다.
- **정지 불변 합성**(`templates::synthesize_template_bank_for_stage`): 현재 합성을 기준 합성(기존 눈 식 + 기존 94포즈 = HEAD 동작)과 병합한다. 기준의 숨은 텍셀·색은 그대로 두고, 기준에 없는 숨은 텍셀은 그 픽셀의 전체 레이어 정지 합성(`core::blend_straight_pixel`, CLI 유효 합성과 같은 함수)이 8-bit로 같을 때만 추가한다 → 정지 기본 포즈 합성은 HEAD와 비트 단위로 같고 숨은 영역은 줄지 않는다. 템플릿 합성을 두 번 돌리므로 CLI 시간이 약 1.4–1.6배.
- **속눈썹 선 연장**(5c): 상위 레이어(앞머리·눈썹·안경)가 휴지에 가린 곳에서 윗눈꺼풀 숨은 영역을 개구부 속눈썹 선을 따라 가시 속눈썹 띠 두께(최소 `0.03·eyeDist`, 메쉬가 덮는 두께)로 잇는다. 없으면 감긴 눈꺼풀이 앞머리 아래로 내려올 때 선에 구멍이 생긴다(Rritteang 끊김의 원인).
- **숨은 영역은 줄지 않는다**: 눈 관련 이음새 요구량은 T10 장과 기존 장(`legacyEye`)을 모두 재서 큰 값을 쓰고, 흰자·홍채가 하위인 이음새는 기존 장 값을 쓴다(접힌 장은 역변환이 없어 요구량이 부풀기 때문, `SeamRequirement.legacyEyeUnderlapPx`·`adoptedUnderlap`). 얼굴 숨은 영역은 눈 레이어 가시 픽셀 전체 아래로 이어진다(감기는 눈꺼풀이 소켓 전체를 쓸고 지나가므로). 이음새 커버리지는 개구부 밖 흰자·홍채 표본(접힘, 노출 면적 0)을 역변환하지 않고 건너뛴다(`check_seam_coverage_with_fold`; 배경 구멍은 노출 래스터가 계속 셈).
- **누출 검사기**(`src-tauri/src/rig/eye_seal.rs`, `t10-v3`): 노출 맵과 같은 ArtMesh 래스터·클리핑 규칙(앱 알파 페이드 없음 — 기하만으로 밀폐 판정)에서 눈마다 머리 좌표 1px 격자로 (a) 누출: `eye=0`이면 흰자/홍채 표본 전부, 아니면 변형된 개구부 선(휴지 속눈썹/아랫선 표본을 실제 윗/아랫눈꺼풀 `deform`으로 옮긴 선) 밖 표본과 개구부 범위 밖에서 보이는 숨은 텍셀, (b) 틈: 윗눈꺼풀 아랫변과 흰자/아랫눈꺼풀 사이·흰자와 아랫눈꺼풀 사이 피부/배경 표본, (c) 윗눈꺼풀 선 끊김(가리는 상위 레이어 열은 이어진 것으로 봄)을 센다. 휴지 기준값(원화 자체의 날개 끝 흰 점 등)을 빼서 휴지 초과분을 결함으로 보고하고, 홍채 중심 이동량·윗눈꺼풀 하강량을 함께 낸다. CLI `stats.json`에 `eyeSeal`, `eyeRig`(프레임), `seams[].legacyEyeUnderlapPx`를 추가하고 `eye_seal/*.png`(봉인 포즈 래스터 렌더)와 `eye_seal/*_owner.png`(16-bit 포즈 소유자)를 쓴다.
- **포즈 포락선**(`src/rig/pose-envelope.json`, 94 → 145포즈): `eyeSeal` 묶음 51포즈 = 표정 5종(`closed`·`smile`·`sad`·좌/우 윙크) × 시선 9(중앙·네 모서리·축 극값) + 부분 깜빡임 `eye` 0.15/0.5 × 시선 3. 표정 포즈는 앱이 LD 기본값으로 평가한 눈 `ShapeDeformInput`을 `shape`로 싣고(12자리 반올림, TS 테스트가 `evaluateRigFrame`과 1e-12로 대조), Rust는 `Pose::shape`로 읽어 `deform`이 쓴다. T13 이음새 요구량·커버리지·노출 맵이 같은 포락선으로 자동 재계산된다(상수 복제 없음).
- **안경 교차부**: 안경 마스크·변형은 바꾸지 않았다. 원인이던 (1) 감긴 눈 위로 흰자 띠가 남아 테 안쪽에 드러나는 것과 (2) σ 압축된 속눈썹이 점선으로 깨지는 것을 위 두 항목(개구부 0, 속눈썹 띠 유지)으로 없앴다. 안경테는 감긴 선 위에 그대로 그려진다(가림 = 정상).
- **메쉬 품질 판정**: 극단 포즈 삼각형은 부호 면적이 휴지 면적의 −5% 아래일 때만 뒤집힘으로 센다(Rust/TS 같은 상수 `EXTREME_FLIP_COLLAPSE_RATIO`). 감기는 개구부의 삼각형은 곡선 위로 납작해지며 방향이 곡률을 따르기 때문이다.

작업:

- `renderCharacterFrame`(`src/rig/render.ts`)에서 `eye*_iris → eye*_white` 및 `face_detail → face` 클리핑이 재생 중(`moving`)뿐 아니라 정지 표정/시선 미리보기에서도 누락 없이 활성화되도록 조건을 정리한다.
- `eye=0` 감은 눈·`미소`·`슬픔`(∩→∪ 곡률)·좌우 윙크에서 `eye*_white` 수축(`core.rs:1382` `0.08` 하한 등)과 `eye*_upper` 윗눈꺼풀 덮임 밴드·알파가 빈틈없이 맞물리도록 Rust/TS 변형 수식을 동기화한다.
- 안경(`acc_glasses`) 교차 부위의 감은 눈 테두리 점선·단절 현상이 나타나지 않도록 윗눈꺼풀 경계와 안경 마스크 경계 처리를 정합한다.

완료: 모든 표정(`closed`/`smiling`/`sad`/좌우 윙크) + 시선(`eyeBallX/Y`) 극값 조합에서 홍채·흰자 누출과 눈꺼풀 외곽 이음새/점선이 0건이다.

## T15. 선화·구조 연장 (숨은 윤곽선 포함)

선행: T9, T14. 주요 파일: `src-tauri/src/analysis/templates.rs`(또는 신규 `analysis/lineart.rs`), `src-tauri/src/core.rs`.

목적: 조화 보간 색상 필드가 만들 수 없는 선 구조(얼굴 윤곽선, 목 옆선, 머리카락 결, 옷깃 테두리)를 노출 밴드 안에서 원화 규칙대로 잇는다.

상태 (2026-11-19): **구현 · 부분 충족 · `cargo test` 75/75, `cargo clippy --all-targets -D warnings`, `npm test` 51/51, `tsc` 통과 · Windows 앱 `미검증`**. 수치·이미지·제한은 [validation.md](validation.md) T15 절.

- **신규 모듈** `src-tauri/src/analysis/lineart.rs`(`t15-v1`): 파츠 텍스처를 채색 레이어(T9 텍스처)와 선화 레이어로 나누고, 숨은 텍셀에 선 레이어(획 연장·숨은 윤곽선)를 합성해 `α·line + (1−α)·colour`로 합친다. 선화 = 가시 증거(알파 ≥ 128, T9 오버레이 텍셀 포함, 홀드아웃 제외)에서 L* ≤ 중앙값 − 25(약 선화 −15 히스테리시스)이면서 반경 2 열림에 사라지는 가는 획. 선 생성은 덮는 상위 레이어와의 T13 이음새 `maxExposureDepthPx`(+2px) 안의 숨은 텍셀로 제한하고, 눈·눈썹·입 아래는 T10 영역이라 그리지 않는다. 확신 판정(`short`·`fitResidual`·`crossing`)·이중 선화 가드·윤곽선 판정의 수치는 모듈 상수와 문서 주석, validation.md에 있다.
- **배치**: `templates::synthesize_template_bank_for_stage`에서 T10 `merge_rest_invariant` **뒤**에 `apply_lineart_pass`로 실행한다(병합 안에서 돌리면 기준 실행의 숨은 텍셀 색으로 되돌려져 94포즈 깊이로 선이 잘림 → 병합이 버린 T15 텍셀 0). 자체 정지 합성 게이트(8-bit 동일, 아니면 색 직선 위 클램프)로 정지 기본 포즈 합성은 HEAD와 0px 차이. `mask`·`fillMask`는 바꾸지 않는다(원화 3종 파츠별 `fillMask` 동일, 감소 0). `--no-lineart` 출력은 HEAD와 파일 단위 동일.
- **이중 선화**: 상위 외곽선 위치(공유 실루엣)에 외곽선을 복사하지 않고, 상위 가장자리 잔여 성분(`seamOutline`)을 연장하지 않으며, 자기 이음새·상위 외곽선과 평행하게 달리는 선을 진행·텍셀 단위에서 막는다. 포락선 20포즈 래스터 검사에서 교차 레이어 이중 선화 원화 3종 0px(원화 선화의 같은 패턴 159 / 3,909 / 1,145px는 HEAD에도 있음).
- **결과**: 연장된 획 0 / 8 / 3개, 건너뜀 1 / 3 / 2개(모두 `fitResidual`), 숨은 윤곽선 37 / 296 / 0px(Himikan / Rritteang / Sutteang). 숨은 영역이 실루엣을 넓힌 고리 중 윤곽선이 생긴 곳이 적은 이유는 대부분 파츠의 가시 실루엣에 T14 기준 선화가 없어서다(`outlineCoverage` < 0.5). T14 홀드아웃 선화 끊김 Himikan 9 → 7, Sutteang 10 → 7, Rritteang 11 → 11, Himikan 정답 129 → 129. T10 눈 검사기 누출·틈·끊김 원화 3종 동일. 얼굴·목 가장자리 비교 이미지에서 전/후 차이는 거의 보이지 않는다 → 완료 조건 **부분 충족**.
- **데이터 계약**: `Part.fillLines?: "extended" | "none"`(선택 필드, schema v3 유지, 구 프로젝트는 미상으로 읽힘, 알 수 없는 값 거부). Rust `RegionReport.lineart`(획·윤곽선 통계, `semantic` 획 플래그). 브라우저 대체 경로(`engine.ts`)·수동 보완은 선 합성을 하지 않고 `none`으로 표시한다.
- 남은 제한: Rritteang(원화 알파 ≤ 253)은 정지 게이트 때문에 선이 대부분 흐려진다(클램프 261). 공유 실루엣 뒷머리 외곽선·옆머리 아래 뒷머리 가닥선(Himikan 정답 끊김 125)은 이중 선화 규칙과 충돌해 잇지 않았다. Sutteang 턱선은 분할에서 `clothes`에 배정되어 얼굴 윤곽선으로 쓰이지 않는다(T11). 숨은 텍셀 단위 `semantic` 표시는 보고에만 있고 프로젝트 마스크로 저장하지 않는다. 이중 선화 검사는 20포즈 하드 래스터 기준이다.

작업:

- 파츠 텍스처를 **선화 레이어**(어둡고 가는 획)와 **채색 레이어**로 분리한다. 채색 레이어는 T9 필드로, 선화 레이어는 별도로 합성한 뒤 다시 합친다.
- 가시 경계에서 끊기는 선화 획을 찾아 접선·곡률을 피팅하고, 최대 노출 깊이까지 연장한다. 획 굵기·색·끝 처리(가늘어짐)는 같은 파츠의 원화 획 통계를 따른다. 연장이 다른 획과 교차하거나 확신이 낮으면 연장하지 않고 `semantic`으로 표시한다.
- **숨은 윤곽선**: `fillMask`가 실루엣을 확장한 구간(예: 옆머리 아래 얼굴 가장자리, 옷깃 아래 목 옆선)에는 원화 윤곽선과 같은 굵기·색의 윤곽선을 템플릿 SDF 경계를 따라 생성한다. 보이는 윤곽선과 이어지는 지점에서 굵기·색이 연속되어야 한다.
- 머리카락 결처럼 반복적인 선은 같은 파츠의 획 방향장을 따라 연장하되, 노출 깊이를 넘는 영역에 새 획을 만들어 넣지 않는다.

완료: T14 지표에서 노출 밴드의 선화 끊김 수가 기준선보다 줄고, 옆머리 흔들림·고개 회전 포즈에서 얼굴·목 가장자리 윤곽선이 연속된다. 이중 선화(5대 기준 ⑤)가 새로 생기지 않는다.

## T11. 추정 숨은 영역(`fillMask` · 숨은 텍스처) 관리 및 수동 보정

> 2026-11-19: T11a(작업 공간 레이아웃)·P3(외부 편집기 왕복)·T11b′(보기·경고)로 나눴다. 앱 내 스무딩·스탬프 브러시는 만들지 않는다("방향 전환" 절).

선행: T9, T13(노출 맵), T15. 주요 파일: `src/App.tsx`, `src/Viewport.tsx`, `src/types.ts`, `src/io.ts`.

작업:

- `Part.mask` / `Part.fillMask` / `Part.texture` / `Part.compositeOrder` 계약을 유지한 채, 정지 원화(`mask`)를 훼손하지 않고 **숨은 영역(`fillMask`) 마스크만 추가·지우기** 할 수 있는 편집 대상 전환(`가시 영역` / `숨은 영역`)과 숨은 텍스처 스무딩·샘플 리터치 브러시를 제공한다.
- 샘플링만으로 복원하기 어려운 복잡 무늬·선화가 가려진 부위(의상 패턴·칼라·리본·안경 등 포함)를 추정 영역 경고로 구분 표시하고, 수동 보정 이력(undo/redo, `approved`/`manual` 보존) 및 `.flat2rig` schema v3 저장·재열기에 그대로 유지한다.
- **(2026-11-18 추가) 숨은 영역을 볼 수 있게 한다**: 숨은 영역은 기본 포즈에서 보이지 않으므로 (1) 파츠 단독 보기, (2) 노출 맵 오버레이(T13), (3) 해당 이음새의 최대 노출 포즈로 고정한 미리보기를 제공한다. 사용자가 고치는 위치가 실제로 드러나는 곳인지 알 수 있어야 한다.
- 경고 우선순위는 `노출 빈도 × 유형 위험도(semantic > texture > line > flat)`로 정한다. 노출되지 않는 숨은 영역에는 경고를 띄우지 않는다.

완료: 가시 `mask` 비겹침 합=원본 전경 알파 불변을 유지한 상태에서 `fillMask`와 숨은 텍스처를 수동 보정·취소/다시 실행·저장/재열기할 수 있다.

## T12. 5대 모션·이음새 + 원본감 자동 검증 게이트 및 회귀 검증

선행: T8–T11, T13–T15. 주요 파일: `src-tauri/src/core.rs`, `src-tauri/src/bin/flat2rig-cli.rs`, `tests/pipeline.test.ts`, `docs/validation.md`.

작업:

- 단일 파츠 메쉬 검사(`check_mesh_quality`)에 더해, 멀티레이어 합성 결과에서 **각 파츠의 독립 메쉬와 텍스처가 움직이는 상태**로 아래 5가지 기준을 자동 판별하는 검증 루틴을 CLI(`stats.json`)와 테스트에 추가한다.
  1. **기본 포즈 자연스러움**: 원본과 동일한 기본 포즈에서 색상·실루엣이 자연스러운가? (가시 색차 및 경계 후광 지표)
  2. **얼굴·목 반대 이동**: 얼굴(`angle_x/y/z`)과 목/몸통을 반대 방향으로 움직여도 턱-목-옷깃 사이에 빈 틈(투명 픽셀 노출)이 없는가?
  3. **눈 감김 누출**: `eye=0` 감은 눈·미소·슬픔·윙크 및 시선 극값에서 `eye*_white` / `eye*_iris` 픽셀이 눈꺼풀 밖으로 새지 않는가?
  4. **머리카락 이동 공백**: `hair` / `hair_side` / `hair_back` 최대 흔들림 시 얼굴/피부/배경의 의도치 않은 빈 공간이 노출되지 않는가?
  5. **이중 선화·흰 테두리**: 파츠 겹침 경계에 이중 선화 잔상이나 반투명 밝은 테두리가 나타나지 않는가?
  6. **(2026-11-18 추가) 노출 영역 원본감**: T14 지표(ΔE2000·팔레트 일치·그래디언트 불연속·선화 끊김)를 노출 밴드에서 기록한다. 1–5번 결함이 0이어도 6번 수치 없이 통과 처리하지 않는다.
- 포즈는 T13의 결정적 포락선 샘플 집합을 사용한다. 대표 포즈 몇 개로 대체하지 않는다.
- 판정 방법을 명시한다. ②·④의 "틈"은 T13 이음새 계약의 커버리지 검사(하위 파츠의 변형된 유효 마스크가 상위 파츠의 변형된 가시 경계 밴드를 덮는지)로 판정하고, 래스터 합성 결과의 투명 픽셀은 보조 지표로 쓴다. 이음새가 아닌 실루엣 바깥의 정상적인 배경 노출을 틈으로 세지 않기 위해서다.
- 모션 각도를 줄여 통과 처리하지 않으며, 실제 보유 원화(`Himikan`, `Rritteang`, `Sutteang`) 및 T7 추가 확보 원화에서 WebView2 E2E·투명 PNG·장시간 재생까지 재검증해 `docs/validation.md`를 갱신한다.

완료: 5대 모션·이음새 검증과 6번 원본감 지표가 CLI/테스트에서 자동 리포트되고, 실제 원화에서 각도 축소 없이 각 항목 통과 또는 미통과 원인이 명시된다.

## T16. (조건부) 질감 예시 합성 · 생성형 인페인팅 연구

> 2026-11-19: 생성형 인페인팅 연구는 조건부 항목에서 **G1a(타당성)·G1b(주 경로 통합)**로 승격했다("방향 전환" 절). 아래 착수 조건은 질감 예시 합성(PatchMatch)에만 남는다.

선행: T14 기준선과 T9·T15 결과. **착수 조건**: T14 수치에서 `texture`/`semantic` 노출 밴드가 T9·T15 이후에도 육안 판정상 원화와 구분될 때만 착수한다. 이 작업은 다른 작업의 선행 조건이 아니다.

- **질감 예시 합성(비생성형 우선)**: 같은 파츠 내측의 예시 패치를 사용하는 PatchMatch 계열 합성을 결정적 시드로 수행한다. 의상 무늬·머리카락 결 질감에 적용하고, 결과가 다른 파츠 색을 끌어오지 않도록 출처 영역을 해당 파츠 `mask` 내측으로 제한한다.
- **생성형 인페인팅(연구 트랙)**: 로컬 ONNX 인페인팅 모델을 검토한다. 채택하려면 `models/manifest.json` 등록, `onnx-model-pipeline` 절차에 따른 Python↔Rust `ort` 오차 검증, 라이선스·배포 크기·CPU 지연 측정이 필요하다. 결과는 `fillKind` 출처를 `generated`로 구분해 표시하며, 원화 `mask` 영역에는 절대 적용하지 않는다.

완료: 채택 여부와 근거(T14 수치 비교, 비용)를 문서에 남긴다. 채택하지 않으면 해당 영역은 `semantic`/수동 영역으로 유지한다.

## 권장 변경 단위 (후속 Phase 2)

| 순서 | 변경 단위 | 핵심 검수 |
| --- | --- | --- |
| 1 | `docs: align product plan, tasks, and invariants to hidden-area expansion` | 계획·규칙·아키텍처 문서 일관성 |
| 2 | `feat(T8): scale per-part overlap fillMask margins by HeadFrame motion` (`79610ec`, 완료) | 목·머리카락·의상 반대/최대 변위 공백 0 (Windows 미검증) |
| 2a | `fix(T8): role-based fill radius dispatch with Rust/TS parity test` (`060f28d`, 완료) | Rust/TS 동일 입력 동일 반경 (공유 fixture 통과, Windows 원화 모션 `미검증`) |
| 3 | `feat(T13): derive seam contracts, pose envelope margins, and exposure map` (T13a `2ba7adc` · T13b `2c53c3e`) | 변형 상수 복제 0(여유분 경로 충족, `part_overlap_margins` 폴백 복제는 잔존), 이음새 커버리지 위반 0(1024px 합성 fixture `holes` 0 충족 · 원화 3종 `holes` Himikan 52 / Rritteang 11,907 / Sutteang 1,974, 결합 전후 동일 → **미충족**), 결합으로 숨은 영역이 줄지 않음(테스트 고정), 노출 면적 기록(합성 fixture + 원화 3종 결합 전/후 기록), Windows 앱 모션·오버레이 GUI `미검증` |
| 4 | `test(T14): add hidden-area fidelity harness (PSD ground truth + holdout)` (`6eb8e41`) | 현 합성기 기준선 수치·비교 이미지(원화 3종 홀드아웃 + Himikan 정답 비교 기록, 기본 실행 출력 불변 확인, `cargo test`/`clippy`/`npm test`/`tsc` 통과; 임계값 미정 → 통과/미통과 판정 없음, Windows 앱 `미검증`) |
| 5 | `feat(T9): decontaminate rim halos, classify fill region type, palette-snapped cel field` (`7434d0d`) | 경계 흰 테두리·목 얼룩 제거 + T14 지표 개선 → 원화 CLI 모션 미리보기에서 목 상단 밝은 얼룩·흰 줄 제거 확인, `flat/cel` 개선은 Himikan 목(정답 6.40→2.66, 홀드아웃 3.25→1.43)·`clothes_inner`(홀드아웃 36.87→2.13)·의상 정답(2.98→2.80)에 한정, Sutteang 홀드아웃 의상 7.66→7.72(악화), 나머지 동일; 분할 불변, 숨은 영역은 상위 이음새 오버레이만 증가; 정지 렌더 이음새 외곽선 원래 수준(Himikan 2.52→2.56, Rritteang 2.56→1.00, Sutteang 2.62→0.46); `cargo test`/`clippy`/`npm test`/`tsc` 통과; Windows 앱 `미검증` |
| 6 | `feat(T10): seal eye clipping and closed-lid curves across expressions` (구현됨) | 감은 눈·슬픔·시선 극값 홍채/흰자 누출 0 → **미충족**: 누출(휴지 초과 px, legacy → T10) 1024 fixture 29,456 → 395, Himikan 25,144 → 557, Rritteang 344,081 → 1,700, Sutteang 48,873 → 198, 틈 23,811/8,370/87,301/36,245 → 180/180/0/144, 윗눈꺼풀 선 끊김 Rritteang 18 → 0(나머지 0 → 0); 시선 극값 홍채 이동 동일·감김 하강 비감소, `fillMask` 감소 0, 정지 기본 포즈 합성(가시·유효) HEAD와 0px; `cargo test` 69/69·`clippy`·`npm test` 50/50·`tsc` 통과; Windows 앱 `미검증` |
| 7 | `feat(T15): separate line art and extend strokes/contours into exposure bands` | 선화 끊김 감소, 이중 선화 신규 0 → **부분 충족**(구현됨): 홀드아웃 선화 끊김 Himikan 9→7·Sutteang 10→7 감소, Rritteang 11→11·Himikan 정답 129→129 그대로; 교차 레이어 이중 선화 신규 0px(20포즈 래스터, 원화 3종); `fillMask` 감소 0·정지 합성(가시·유효) HEAD와 0px·T10 눈 검사기 동일; 얼굴·목 가장자리 윤곽선 연속은 대부분 파츠가 윤곽선 판정 미달이라 미충족; `cargo test` 75/75·`clippy`·`npm test` 51/51·`tsc` 통과; Windows 앱 `미검증` |
| 8 | `feat(T11a): PhotoCraft-style workspace layout and pixel cat progress` | 기능 손실 0, 1280/1024px, 체크포인트별 커밋 |
| 9 | `research(G1a): local inpainting feasibility (LaMa-class ONNX)` | 라이선스·크기·지연·원화 3종 나란히 비교 → 채택/기각 |
| 10 | `feat(P1): open layered PSD as input` | Himikan PSD 열기, 레이어→역할 매핑, `mask`/`fillMask` 유도, 비`normal` 표시 |
| 11 | `feat(P2): project art as embedded PSD + rig.json (schema v4)` | v3 읽기 유지, v4 왕복 |
| 12 | `feat(P3): external editor round-trip (PhotoCraft)` | 가시 `mask` 보호, 출처 `manual` |
| 13 | `feat(G1b): inpainting as primary hidden-area synthesizer` | manifest·`ort` 오차 검증, 출처 `generated`, 규칙 폴백 |
| 14 | `feat(T11b): hidden-area views and exposure warnings` | 단독 보기·노출 오버레이·최대 노출 포즈·경고 |
| 15 | `test(T12): automate 5-point defect + fidelity + visual-review gate` | 5대 검증 + 원본감 + 육안 판정 기록 |

## 이번 지시의 종료 기준

개발자는 다음을 보고한다: 구현한 작업 ID(T8–T16), 변경 파일, 실행/확인 방법, 테스트 결과, 5대 모션·이음새 검증 수치, 노출 맵 면적과 원본감 지표(기준선 대비), 수동·승인 `mask`/`fillMask` 보존 결과, 저장/재열기 결과, 남은 제한. 모션 각도를 축소하거나 미검증 항목을 통과 처리하지 않는다.
