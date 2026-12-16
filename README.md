# flat2rig

일러스트·레이어 PSD·로컬 분해 결과(See-through / ComfyUI Ming-Image)를 불러와 **원본 일러스트의 시각적 정체성을 유지하면서 파츠를 만들고 표정을 조정해 움직이는 캐릭터로 저장**하는 MIT 오픈소스 로컬 도구(Tauri v2 + Rust + React/TypeScript, Vite 브라우저 모드 지원)입니다. Live2D Cubism Editor 후반 작업용 PSD·리깅 초안·파라미터 참고 CSV 내보내기도 선택적인 고급 출력으로 지원합니다.

**라이브 움직임은 외부 엔진이 맡습니다.** 데스크톱 앱의 `4 재생` 단계에서 [LangCore Live2D Studio](https://github.com/Misakago/langcore-live2d-studio)(AGPL-3.0)를 동의 후 GitHub에서 직접 내려받으면, flat2rig가 만든 캐릭터 팩을 넣어 고개·물리·표정을 flat2rig 창에서 움직이고 데스크톱 펫으로 띄울 수 있습니다. LangCore는 이 저장소에 포함되지 않으며 수정하지 않고 별도 프로세스로 실행합니다. 함께 들어 있는 기본 캐릭터에는 별도 이용 조건(대부분 비상업·변경 금지)이 있습니다. 구조와 라이선스 경계는 [langcore-engine-plan.md](docs/langcore-engine-plan.md)를 보세요. 엔진이 없어도 간단 미리보기(눈 깜빡임·호흡·머리카락 흔들림·표정)로 확인할 수 있습니다.

Rust 백엔드는 메쉬·변형 엔진(`src-tauri/src/core/`), 이음새 결합 및 품질 게이트(`src-tauri/src/rig/`), 외부 엔진 관리(`src-tauri/src/engine_host/`), `ort` CPU 기반 선택적 ONNX 추론(`YOLOv3`, `HRNetV2`, `U2NetP`, `MobileSAM`)과 CLI 파이프라인(`flat2rig-cli`)을 제공합니다. React·TypeScript 프론트엔드는 4단계 + 고급 작업 탭(`1 준비 → 2 표정 → 3 조정 → 4 재생`, `고급`), 브라우저 대체 연산 경로(`src/engine.ts`), WebGL/Canvas 2D 미리보기를 제공합니다.

## 빠른 실행 방법

### 사전 준비

- **브라우저 모드 빠른 실행**: Node.js 20 이상
- **라이브 엔진**: Node.js 22.18 이상(22.x) 또는 24 LTS, 내려받기 약 240MB · 설치 약 480MB
- **데스크톱 앱 실행 · 빌드 (Windows)**: Node.js 20 이상, Rust MSVC 도구 모음(`rustup`), Visual Studio C++ Build Tools, WebView2 Runtime

### 1) 의존성 설치 (최초 1회)

```powershell
npm ci --legacy-peer-deps
```

### 2) 데스크톱 앱 실행 (권장 · 전체 기능)

```powershell
npm run desktop
```

- `tauri dev`가 내부적으로 `npm run dev`(`http://127.0.0.1:1420`)와 Tauri 데스크톱 창을 함께 실행합니다.
- 최초 Cargo 빌드 시 `ort`의 ONNX Runtime 라이브러리를 내려받습니다.

### 3) 브라우저 모드로 빠르게 실행 (Rust/MSVC 빌드 없이 즉시 실행)

```powershell
npm run dev
```

실행 후 브라우저에서 `http://127.0.0.1:1420`을 엽니다.

- **지원 기능**: 레이어 PSD 열기/매핑, 표정·조정·WebGL/Canvas 2D 미리보기, `.flat2rig`(Schema v4) 저장/열기, 외부 편집용 PSD 내보내기·다시 가져오기, Cubism PSD 내보내기
- **데스크톱 전용 기능 제한**: 라이브 엔진·데스크톱 펫, See-through 외부 프로세스 실행, 로컬 Rust `ort` ONNX 추론, 네이티브 파일 저장 대화상자는 데스크톱 앱(`npm run desktop` 또는 `.exe`)에서만 동작합니다. 브라우저 모드에서는 TypeScript 대체 연산 경로와 브라우저 파일 다운로드를 사용합니다.

### 4) Windows 실행 파일(`.exe`) 빌드

```powershell
# 릴리즈 빌드 → src-tauri/target/release/flat2rig.exe
npm run desktop:build

# 빠른 로컬 확인용 디버그 빌드 → src-tauri/target/debug/flat2rig.exe
npm run desktop:build -- --debug
```

- `--no-bundle` 설정으로 실행 파일만 생성하며 `.msi` 설치 프로그램은 만들지 않습니다.
- `.exe`를 다른 폴더로 옮길 때는 같은 폴더에 생성된 DLL(예: `onnxruntime.dll`)도 함께 복사해야 합니다.

## 선택 준비: 외부 도구 · ONNX 모델

### See-through 외부 도구 (단일 이미지 → 레이어 PSD 분해)

OpenRAIL++ 가중치 라이선스 분리를 위해 앱에 번들하지 않습니다. 사용자가 `shitagaki-lab/see-through`를 로컬에 설치한 뒤 데스크톱 앱에서 아래 경로로 설치 폴더를 연결해 사용합니다.

- 상단 메뉴: `파일 > See-through로 분해 (외부 도구)…`
- 작업 탭(`1 준비`): `See-through 외부 도구 설정`

### ONNX 모델 5종 (`models/manifest.json`)

자동 얼굴·랜드마크 검출 및 `실험` 메뉴의 내장 단일 이미지 자동 분리에 사용합니다. 레이어 PSD 작업이나 수동 랜드마크 배치·기하 폴백만 사용할 때는 모델 없이도 실행할 수 있습니다.

```powershell
# 1) U2NetP 배경 모델 다운로드 (앱 내 ONNX 모델 관리 모달에서도 SHA-256 자동 다운로드 지원)
powershell -ExecutionPolicy Bypass -File scripts/download-model.ps1

# 2) 얼굴 검출(YOLOv3), 28점 랜드마크(HRNetV2), MobileSAM 인코더/디코더 내보내기
python tools/model-export/export_models.py
```

앱 상단 헤더의 `모델` 버튼 또는 `실험 > 내장 자동 분리 ONNX 모델 관리…`(`도움말 > ONNX 모델 관리…`) 모달에서 5개 역할별 SHA-256 검증 상태를 확인하고 `.onnx` 파일을 직접 연결할 수 있습니다.

## 주요 작업 흐름 (`1 준비 → 2 표정 → 3 조정 → 4 재생`)

1. **레이어 PSD 열기 · See-through 분해 · 프로젝트 열기 (`1 준비`)**
   - 시작 화면이나 `파일` 메뉴에서 레이어드 PSD 열기, See-through 외부 분해, 기존 `.flat2rig` 프로젝트 열기를 선택합니다(드래그 앤 드롭 및 `Ctrl+V` 파일/경로 붙여넣기 지원).
   - 레이어드 PSD는 파츠 매핑과 깊이 순서를 확인한 뒤 알파 가중 분할(가시 영역 `mask` + 위 파츠에 덮인 숨은 영역 `fillMask`)로 파츠를 생성하며, `hair_front_*`, `hair_side_*`, `hair_back_*` 등 가변 다중 머리카락 레이어를 포함해 합성·변형·내보내기에 반영합니다.
   - `.flat2rig` 프로젝트는 **Schema v4**(`art.psd` + `rig.json` + 원본/마스크 바이너리)로 저장·복원하며 Schema v1~v3 하위 호환 읽기를 지원합니다.
2. **외부 편집기(PhotoCraft 등) PSD 왕복 및 수동 보정 (`1 준비`)**
   - `파일 > 외부 편집용 PSD 내보내기 (PhotoCraft)…`(또는 `고급` 탭의 `외부 편집용 PSD 내보내기`)로 `art.psd`를 내보내 수정한 뒤 `파일 > 수정된 PSD 다시 가져오기…`로 프로젝트에 재반영할 수 있습니다.
   - 다시 가져오기 시 가시 영역 변화가 감지되면 확인 모달로 경고를 표시하며, 사용자가 수정한 랜드마크(`provenance: "manual"`)와 리깅·표정 설정은 보존합니다.
   - 앱 내부에서는 `F`/`L` 랜드마크 수정, `B`/`E` 브러시 보정, `Space+드래그` 캔버스 패닝, 레이어 그룹·개별 가시성/솔로 토글을 지원합니다.
3. **표정 · 조정 · 재생 (`2 표정`, `3 조정`, `4 재생`)**
   - 이음새 결합 변형(`hair_body` 및 얼굴·목 이음새 결합), 덮개식/분리식 입 리그(`MouthFrame` 개구부 클램핑), 눈 감김 시 흰자(`eye*_white`)와 홍채(`eye*_iris`) 클리핑 밀폐를 Rust(`src-tauri/src/core.rs`)와 TypeScript(`src/engine.ts`)에서 동일하게 유지합니다.
   - 8종 기본 표정 프리셋과 사용자 커스텀 표정 저장·불러오기, 눈·입 대체 모양 미세 조정, 간단 미리보기(눈 깜빡임·호흡·유휴 시선)와 **투명 배경 PNG 저장**을 지원합니다. `라이브로 움직이기`는 위의 외부 엔진으로 재생합니다.
4. **선택적 고급 내보내기 (`고급` / `파일 > 내보내기…`)**
   - Cubism Editor 후반 작업용 레이어드 PSD(`character_import.psd`), `masks/*.visible.png` / `*.fill.png`, 자체 `rig-draft.json`, 파라미터 참고 목록 `parameters-reference.csv`(Cubism CSV 샘플을 연결한 경우 `parameters.csv`), `validation.json`을 내보냅니다.
   - **전달 경계**: `exportPsd`(`src/io.ts`)는 이미지 레이어·오프셋·`normal` 블렌드 모드만 전달합니다. 프로젝트 레이어 합성 모드는 `normal`·`multiply`·`additive` 3종만 허용하며 미지원 합성 모드를 조용히 `normal`로 바꾸지 않습니다. 자체 `rig-draft.json`과 참고용 CSV는 Cubism 공식 자동 리깅 가져오기 포맷이 아니며, 실제 Live2D Cubism Editor 가져오기(`cubismEditorImport`)는 **미검증**(`"not-tested"`) 상태로 기록됩니다.
5. **`실험` 메뉴 (내장 단일 이미지 자동 분리)**
   - 레이어가 없는 단일 일러스트에서 4단계 자동 분리(T9·T10·T15)를 실행하는 레거시 경로는 상단 `실험` 메뉴와 시작 화면의 `실험 기능 · 내장 단일 이미지 자동 분리 (품질 제한)` 접힘 영역에 격리되어 있습니다. 오프라인 폴백과 CLI 자동 평가 용도로 유지됩니다.

## 검증 · CLI · 빌드 캐시 관리

### 테스트 및 린트

```powershell
npm test
npx tsc --noEmit
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --lib
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

# ONNX Python vs Rust 정합성 평가 (tools/model-export/.venv 필요)
tools/model-export/.venv/Scripts/python.exe tools/evaluation/evaluate.py

# 디버그 데스크톱 빌드 후 WebView/IPC 스모크 확인
npm run desktop:build -- --debug
npm run test:native
```

### `flat2rig-cli` 실행

```powershell
# 레이어 디렉터리 입력(권장) + 극단 포즈 렌더 + stats.json(t12Gate 포함)
cargo run --manifest-path src-tauri/Cargo.toml --release --bin flat2rig-cli -- --from-layers LAYER_DIR --pose-renders artifacts/out

# 단일 이미지 자동 분리(실험 경로) + T14 홀드아웃 평가
cargo run --manifest-path src-tauri/Cargo.toml --release --bin flat2rig-cli -- --pose-renders --eval-holdout INPUT.png artifacts/out

# 얼굴·랜드마크·MobileSAM 분석 JSON 출력
cargo run --manifest-path src-tauri/Cargo.toml --bin flat2rig-cli -- --analyze --full INPUT.png artifacts/analyze.json

# 멀티 데이터셋 T12 게이트 리포트 집계 (tools/evaluation/.venv 필요)
tools/evaluation/.venv/Scripts/python.exe -I tools/evaluation/t12_gate.py --out artifacts/t12 --run label=artifacts/out
```

- **검증 범위**: PhotoCraft MCP 기반 `art.psd` 왕복 및 Cubism 내보내기 PSD 검사, 6개 데이터셋 CLI 자동 검증 게이트(`t12Gate`), Rust/TypeScript 단위·정합성 테스트는 자동 검증이 완료되었습니다. Windows WebView2 실화면 GUI, 사람 육안에 의한 최종 품질 판정, 실제 Cubism Editor 가져오기는 **미검증**입니다.

### 빌드 캐시(`src-tauri/target`) 관리

`src-tauri/target/`에 Cargo 빌드 캐시가 누적될 수 있습니다. 실행 중인 `tauri dev`나 Cargo 빌드 프로세스가 없을 때만 아래 명령으로 정리하세요. `models/` 폴더의 `.onnx` 파일과 `manifest.json`은 런타임 에셋이므로 삭제하면 안 됩니다.

```powershell
# 예: src-tauri 폴더에서 특정 프로파일 캐시 정리
cargo clean --manifest-path src-tauri/Cargo.toml --profile dev
cargo clean --manifest-path src-tauri/Cargo.toml --release
```

## 문서 및 디자인 참조

- [제품 계획](docs/product-plan.md) · [개발 태스크](docs/development-tasks.md) · [실루엣 점검](docs/template-architecture-review.md) · [검증 기록](docs/validation.md) · [모델 안내](models/README.md) · [MVP 사양](docs/mvp-spec.md) · [구현 계획](docs/implementation-plan.md)
- 화면 테마: [DESIGN.md](DESIGN.md) · [src/design.css](src/design.css)
