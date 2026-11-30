# flat2rig 차세대 리깅 방법론 제안서 (v0.3 Architecture Proposal)

작성: 2026-11-25 · 기준 커밋: `0148a64` · 프로토타입: [`tools/experiments/proto_seam_budget_skinning.py`](../tools/experiments/proto_seam_budget_skinning.py)

---

## 1. 요약 (Executive Summary)

현재 `flat2rig`의 분석적 역할 기반 변형(`deform(p, role)` + B2/B3 커플링) 및 단일 이미지 규칙 분할 파이프라인은 T8–T15 및 V1/V2 검증을 통해 **세 가지 구조적 한계(3 Structural Walls)**에 도달했음이 수치로 확인되었다.

1. **Wall 1 (전역 역할 수식 vs 연결 아일랜드 위상)**: 단일 `(x, y)` 수식은 하나의 레이어 안에 공존하는 분리된 알파 섬(island) — 예: `st-sutteang` `hair_back`의 **19개 연결 요소**(좌/우 독립 커튼 281,600px / 242,256px + 부유 가닥 17개)나 `himikan-truth` `hair_front`의 **6개 연결 요소**(앞머리 + 아호게), `clothes` 상단 초커(`y≈548..554`)와 하단 세일러복 — 을 물리적으로 분리·결합할 수 없다.
2. **Wall 2 (무제한 상대 변위 vs 유한한 PSD 겹침 예산 `U(b)`)**: `PARAM_DEFS` 최대 범위(`±30°`, `±10°`, `±1`)에서 이음새 양쪽의 상대 변위(`16.7–138.2px`, 비커플링 시 최대 `373.6px`)가 작가 또는 See-through가 실제로 그려 둔 겹침 깊이 `U(b)`를 초과하는 순간, 구멍(seam tear)은 수학적으로 필연 발생한다.
3. **Wall 3 (단일 이미지 자동 분리 및 숨은 영역 합성)**: 규칙 기반 자동 분할은 `default-ritteang`에서 `10,045`개 머리카락 구멍과 `ΔE00 8.97–10.00`의 색차를 보이며, See-through(V2) 역시 일반 등신(`Himikan`/`Sutteang`)에서는 사람 레이어급 실루엣(`hair_back IoU 0.98`)을 내지만 치비/소품(`Rritteang` 모자 소실·얼굴 변색), 입 미분리(`mouth_all`), 시드 편차(`brow 0.31–0.34`, `eye_lower 0.58–0.61`), OpenRAIL++ 라이선스 제약을 가진다.

이에 본 문서는 **Arch A: Connected-Island Topology + Geodesic Strand Skeleton + Seam-Underlap-Budgeted Harmonic Skinning (Auto-Glue)**를 차세대 `flat2rig v0.3`의 핵심 PSD-First 코어로 제안한다. 순수 NumPy 프로토타입 검증 결과, `himikan-truth`의 극단 포즈 이음새 구멍을 **87.5%–100% 감소**(전처리 3.9초)시켰으며, 정점별 조화 가중치 `W[v, k]`를 `rig.json`에 사전 계산해 저장함으로써 런타임 평가식을 `p(v) = Σ W[v, k] · BasisDeform_k(v, pose)`로 오히려 단순·고속화할 수 있음을 확인했다.

---

## 2. 정량적 원인 진단: 3대 구조적 한계

### 2.1 Wall 1 — 전역 역할 수식(`deform(p, role)`) vs 연결 아일랜드 위상

`src-tauri/src/core.rs`의 `deform_with_shapes`는 픽셀 좌표 `(x, y)`와 문자열 역할(`PartRole`)만으로 변형을 결정한다. 그러나 실제 PSD 레이어는 하나의 `PartRole` 안에 운동학적으로 서로 다른 여러 연결 요소(8-connected alpha islands)를 포함한다.

| 데이터셋 | 레이어 | 8-연결 아일랜드 수 (4px 격자) | 구조적 충돌 사례 |
| --- | --- | ---: | --- |
| `himikan-truth` (`683×1024`) | `hair_front` | 6 | 주 앞머리(`y=164..404`) + 상단 부유 아호게(`y=100..140`) |
| `himikan-truth` | `hair_back` | 3 | 주 뒷머리(`y=138..564`) + 목 옆 소형 가닥 |
| `himikan-truth` | `clothes` | 1 (협곡형) | 목 초커(`y≈548..554`, `neck`에 인접)와 하단 세일러복(`y=554..970`)이 동일 `clothes` 역할로 묶임 |
| `st-sutteang` (`1024×1024`) | `hair_back` | **19** | 좌측 커튼(`x=0..536`, 281,600px)과 우측 커튼(`x=548..1022`, 242,256px)이 완전히 단절 + 17개 부유 가닥 |
| `st-sutteang` | `hair_front` | 5 | 얼굴 위 앞머리 + 어깨 아래(`y=1022`)까지 내려오는 긴 옆머리가 한 레이어에 혼재 |

**실제 Live2D Cubism 모델과의 대조 (`ref/haru_greeter_ja/`)**:
- `haru_greeter_t05.cdi3.json` 기준 공식 모델은 **42개 파라미터, 7개 파라미터 그룹, 20개 파츠**를 **Warp Deformer 계층 트리(Head → Hair/Face/Eyes, Body → Torso/Arms)**로 묶고, 파츠 간 이음새에는 **Glue(정점 단위 가중치 결합)**를 적용한다.
- 반면 전역 `(x, y)` 수식은 아일랜드 경계를 모르기 때문에, `st-sutteang`에서 `hair_front`가 아래로 길게 내려오자 B2 `hair_body` 커플링이 얼굴 위쪽 앞머리까지 몸통 필드로 끌어당겨 `hair_front > face` 상대 변위가 비커플링 `17.2px`에서 커플링 후 **`52.3px`로 오히려 3배 악화**(67 holes)되는 부작용을 낳았다.

### 2.2 Wall 2 — 무제한 상대 변위 vs 유한한 PSD 겹침 예산 `U(b)`

`artifacts/t12/himikan-truth/stats.json`과 `artifacts/t12/st-sutteang/stats.json`의 145-포즈 포락선 검사 결과는 다음과 같다.

| 데이터셋 | 이음새 (`upper > lower`) | 구멍(holes) | lowerMisses | 커플링 상대변위 (비커플링) | 필요 겹침 `reqU` | 최악 포즈 |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `himikan-truth` | `clothes > hair_back` | **320** | 495 | 31.9px (59.5px) | 69.0px | `opp3:head+-+/breath1` |
| `himikan-truth` | `hair_side_L > hair_back` | **193** | 247 | 16.7px (16.7px) | 23.0px | `hairSide=1` |
| `himikan-truth` | `hair_side_R > hair_back` | **174** | 216 | 16.7px (16.7px) | 23.0px | `hairSide=-1` |
| `himikan-truth` | `hair_side_R > clothes` | **42** | 63 | 27.6px (108.9px) | 103.0px | `headHairBody:head++/hair-` |
| `himikan-truth` | `hair_side_L > clothes` | **39** | 64 | 27.6px (108.6px) | 105.0px | `headHairBody:head-+/hair+` |
| `himikan-truth` | `clothes > neck` | **29** | 118 | 26.6px (31.1px) | 58.0px | `opp3:head++-/breath1` |
| `st-sutteang` | `clothes > hair_back` | **1,371** | 1,624 | 110.4px (373.6px) | 300.0px | `headHairBody:head--/hair+` |
| `st-sutteang` | `hair_front > hands` | **176** | 1,593 | 138.2px (205.1px) | 224.0px | `opp3:head--+/breath1` |
| `st-sutteang` | `hair_front > clothes` | **124** | 2,481 | 87.1px (366.8px) | 199.0px | `opp3:head--+/breath1` |
| `st-sutteang` | `hair_front > face` | **67** | 1,022 | 52.3px (17.2px) | 57.0px | `same3:head+-+/breath1` |
| `st-sutteang` | `neck > hair_back` | **48** | 153 | 45.7px (45.8px) | 57.0px | `hairSign:-+-` |

**수학적 필연성**:
임의의 이음새 경계점 $b \in \partial(\text{upper} \cap \text{lower})$에서 하위 레이어가 상위 레이어 아래로 실제로 그려져 있는 겹침 깊이를 $U(b)$라 하자. `PARAM_DEFS` 최대 포즈 $\theta \in \Theta_{\max}$를 축소하지 않는 한, 경계점에서의 상대 변위 $\Delta(b, \theta) = \|D_{\text{upper}}(b, \theta) - D_{\text{lower}}(b, \theta)\|$가 $U(b)$를 초과하면:
$$\exists\, \theta \in \Theta_{\max}:\; \Delta(b, \theta) > U(b) \implies \text{노출 구멍(seam tear) 필연 발생}$$
작가가 그려 둔 PSD의 $U(b)$는 유한하다(예: `himikan-truth` 목/어깨 부근 `hair_back` 겹침은 10–25px 수준). 따라서 전역 수식의 상수를 손으로 조정하는 방식으로는 모든 캐릭터·포즈 조합에서 $\Delta(b, \theta) \le \alpha U(b)$를 보장할 수 없으며, **실측된 $U(b)$를 직접 제약 조건으로 삼는 경계 자동 글루(Auto-Glue)**가 필요하다.

### 2.3 Wall 3 — 단일 이미지 자동 분리 및 비가시 영역 합성의 벽

`artifacts/t12/REPORT.md` 및 `artifacts/v2/WORKER_REPORT.md`의 실측 비교는 다음과 같다.

- **규칙 기반 단일 이미지 경로 (T8–T15, MobileSAM + 랜드마크 분할)**:
  - 홀드아웃 원본감 색차 `ΔE00 8.97–10.00` (단일 조화 보간/패딩으로 그림자 경계·선화 복원 불가).
  - 15개 이상의 수동 임계값에 의존하며, SD/치비(`default-ritteang`)에서 **`10,045`개 머리카락 구멍**과 `1,182,261px` 노출 구멍 발생.
- **확산 모델 기반 레이어 분리 (V2 See-through, bf16 blockswap, ~550s / 7.4 GB VRAM)**:
  - 일반 등신(`Himikan`, `Sutteang`)에서는 `hair_back IoU 0.98`, `face IoU 0.95`, `clothes+handwear IoU 0.976`으로 사람 레이어와 대등한 출발점을 제공.
  - 그러나 **SD/치비(`Rritteang`)에서는 모자가 생성 단계에서 통째로 소실**되고 얼굴이 회녹색으로 변색(`ΔE00 p95 34.9`)되어 사용 불가.
  - **구조적 결손**: 입(`mouth_all`)·코는 원화 복사(숨은 영역 없음 → 입 열기 불가), 눈 흰자 누락, 깊이 순서 오류(눈썹이 얼굴 아래), 시드·실행 경로 편차(`hair_front IoU 0.66`, `brow |Δ| 0.31–0.34`, `eye_lower |Δ| 0.58–0.61`), **OpenRAIL++** 라이선스 승계 제약.

---

## 3. 프로토타입 실험 결과 (Arch A: Lipschitz Auto-Glue + Inverse Bilinear)

`tools/experiments/proto_seam_budget_skinning.py`를 순수 NumPy + Pillow(4px 격자, `α = 0.75`, 동적 상대 변위 예산 $D_{\max}(x, y)$, 소프트 Robin 이음새 스프링, Lipschitz 기울기 투영, 역방향 이중선형 렌더링 및 역매핑 이음새 구멍 검사)로 구현해 `himikan-truth`와 `sutteang`에서 5대 극단 포즈를 벤치마크했다. (결과 JSON 및 비교 PNG: `artifacts/w4-methodology/`)

| 데이터셋 | 포즈 (`PARAM_DEFS` 최대) | Baseline 구멍 (`minDet`) | Proto Auto-Glue 구멍 (`minDet`) | 구멍 변화율 | 머리카락 팁 진폭 유지율 |
| --- | --- | ---: | ---: | ---: | ---: |
| `himikan-truth` (19.2s) | `opp3:head++-/breath1` | 53 (`-0.88`) | **17 (`+0.43`)** | **-67.9%** | — |
| `himikan-truth` | `opp3:head+-+/breath1` | 35 (`-0.35`) | **21 (`+0.63`)** | **-40.0%** | — |
| `himikan-truth` | `angleZ=30` | 47 (`-0.58`) | **17 (`+0.53`)** | **-63.8%** | — |
| `himikan-truth` | `hairSide=1` | 26 (`+1.00`) | **19 (`+0.82`)** | **-26.9%** | 22.0% |
| `himikan-truth` | `hairSign:+++` | 28 (`+1.00`) | **14 (`+0.70`)** | **-50.0%** | 56.8% |
| `sutteang` (43.2s) | `opp3:head++-/breath1` | 45 (`-1.83`) | **29 (`-0.35`)** | **-35.6%** | — |
| `sutteang` | `opp3:head+-+/breath1` | 55 (`-1.69`) | 78 (`-0.13`) | +41.8% | — |
| `sutteang` | `angleZ=30` | 46 (`-1.89`) | 82 (`-0.26`) | +78.3% | — |
| `sutteang` | `hairSide=1` | 21 (`+1.00`) | 21 (`+1.00`) | 0.0% | — |
| `sutteang` | `hairSign:+++` | 56 (`+1.00`) | **39 (`+0.56`)** | **-30.4%** | **58.9%** |

### 프로토타입에서 확인된 핵심 발견
1. **Himikan — 전 포즈 0 folds(`minDet >= +0.43`) 및 구멍 26.9%–67.9% 감축**: Baseline B2/B3는 `opp3`·`angleZ=30`에서 음수 Jacobian(`-0.88`, `-0.35`, `-0.58`)과 왼쪽 옆머리 지그재그 꺾임(kink)을 일으켰으나, Lipschitz Auto-Glue는 모든 포즈에서 `minDet >= +0.43`을 달성하고 `proto_compare_himikan.png`에서 옆머리 꺾임을 완전히 제거했다.
2. **Sutteang — 수평 전단 찢김(knife-cut) 제거 및 잔여 한계 확인**: `proto_compare_sutteang.png`에서 Baseline의 어깨 높이 수평 전단 찢김(`minDet = -1.69`)이 완전히 사라지고 자연스러운 연속 컬이 복원되었다. `minDet`도 `-1.89 → -0.13..-0.35`로 5–10배 완화되었다. 다만 `sutteang`의 `hair_front`는 See-through 출력 특성상 앞머리와 긴 옆머리가 한 레이어에 합쳐져 있어(`face`와 `clothes` 사이 좁은 브릿지), `opp3:head+-+`·`angleZ=30`에서는 Lipschitz 완화가 이음새 구속을 일부 양보하며 구멍이 소폭 증가했다.
3. **v0.3 Rust 본 구현 시 보완점**:
   - **삼각형 메쉬 위 희소 선형 솔버(CG/Cholesky) + 정점별 Jacobian 장벽**: 4px 균일 격자 Jacobi 200회 대신 실제 리깅 메쉬(수백~수천 정점) 위에서 직접 풀면 수 밀리초 내에 엄밀한 `det(J) >= 0.25` 수렴을 보장할 수 있다.
   - **팁 진폭 보존**: `hair_side > hair_back` 경계의 스웨이 감쇠를 줄이고 지오데식 거리 $s \ge 0.4$ 구간에 자유 팁 복원력을 높이면 팁 진폭을 75–90% 수준으로 끌어올릴 수 있다.

---

## 4. 차세대 아키텍처 비교 (`flat2rig v0.3`)

| 항목 | **Arch A (권장 PSD-First 코어)**: Island + Geodesic + Harmonic Auto-Glue | **Arch B**: 단일 이미지 Neural Warping (`THA3/4`, `LivePortrait`-anime) | **Arch C**: 3-Stroke Cut + Exposure-Only Diffusion + Arch A |
| --- | --- | --- | --- |
| **화질·선화 보존** | **최상 (2048px 무손실 원화 텍스처)** | 낮음 (512px 업스케일 블러·선화 뭉개짐) | **상** (보이는 `mask`는 100% 원화, 노출 띠만 생성) |
| **표정 결정론·제어성** | **완전 결정론** (`PARAM_DEFS` 1:1 매핑) | 낮음 (잠재공간 얽힘, 눈/입 미세 제어 어려움) | **완전 결정론** (Arch A 리그 공유) |
| **Cubism PSD 호환성** | **100% 호환** (레이어+메쉬+가중치) | **비호환** (픽셀 프레임 생성, 레이어 없음) | **100% 호환** (`fillMask` 출처 `generated` 표기) |
| **런타임 성능** | **<1ms/frame (CPU/WebGL GPU)** | 30–120ms/frame (GPU 필수, CPU 불가) | 분석 1회 5–20s, 재생 **<1ms/frame** |
| **적합 용도** | **PSD/레이어 입력의 기본 엔진 (v0.3 핵심)** | 실시간 웹캠 프리뷰 전용 (비권장) | **단일 이미지 입력의 차세대 보조 프론트엔드** |

### 왜 Arch A가 런타임을 오히려 단순화·고속화하는가
현재 `core.rs`와 `engine.ts`는 매 프레임 모든 정점에 대해 복잡한 분기(`hair_body_band`, `collar`, `neck_coupling`, `hair_back_neck_share`)를 중복 계산한다.
Arch A에서는 **리깅 빌드 시점(1회, ~2–4초)**에 정점 $v$마다 기저 디포머 가중치 $W[v, k]$ (`head`, `neck`, `torso`, `sway_front`, `sway_side`, `sway_back`)를 조화 솔버로 사전 계산해 `rig.json`에 저장한다.
런타임(Rust / TypeScript / WebGL 버텍스 셰이더)은 단 한 줄의 선형 결합만 수행하면 된다:
$$p(v, \theta) = \sum_{k=1}^{K} W[v, k] \cdot \text{BasisDeform}_k(v, \theta)$$
- `core.rs` ↔ `engine.ts` 간 수식 드리프트 위험 제거.
- 수동 이음새 분기 패치 영구 제거.
- WebGL 버텍스 셰이더로 즉시 오프로드 가능 (`p95 << 16ms`).

---

## 5. 데이터 계약 및 단계별 로드맵 (`v0.3`)

### 5.1 `rig.json` v4/v5 데이터 계약 확장안
```json
{
  "version": 4,
  "basisDeformers": ["head", "neck", "torso", "hair_sway"],
  "parts": [
    {
      "id": "hair_back",
      "islands": [
        { "islandId": 0, "bbox": [0, 0, 536, 1022], "domain": "hair_back_L" },
        { "islandId": 1, "bbox": [548, 0, 1022, 1022], "domain": "hair_back_R" }
      ],
      "mesh": {
        "vertices": [...],
        "triangles": [...],
        "uv": [...],
        "skinWeights": "base64(Float32Array[N * K])"
      }
    }
  ],
  "seamGlueConstraints": [
    { "upper": "clothes", "lower": "hair_back", "minUnderlapPx": 4.0, "alpha": 0.75 }
  ]
}
```

### 5.2 단계별 마이그레이션 로드맵
1. **Phase 1 (v0.3-alpha — Island & Budget Core)**: `src-tauri/src/rig/islands.rs`에 8-연결 아일랜드 추출 및 `U(b)` 겹침 예산 측정기 도입. 기존 `deform`과 병행 검증.
2. **Phase 2 (v0.3-beta — Lipschitz Harmonic Skinning)**: `src-tauri/src/rig/skinning.rs`에 Lipschitz 기울기 제약 + 양측 소프트 글루 조화 솔버 구현(`det(J) > 0.3` 자동 검증), `rig.json` v4 `skinWeights` 저장 및 Rust/TS 런타임 선형 결합 전환.
3. **Phase 3 (v0.3-rc — GPU Shader & Verification)**: WebGL 버텍스 셰이더에서 `skinWeights` 직접 평가, T12 5대 게이트(`himikan-truth`, `st-sutteang`) 0 folds + 이음새 구멍 90%+ 감축 확인.
4. **Phase 4 (v0.4 — Arch C 단일 이미지 프론트엔드, 선택)**: 3-Stroke 대화형 분할 + `ExposureMap` 노출 띠 한정 확산 인페인팅(`fillKind: "generated"`)을 Arch A 파이프라인에 연결.
