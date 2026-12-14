# 캐릭터 제작 레시피 (2026-12-14)

LangCore 외부 엔진용 캐릭터 팩을 만드는 방법이다. 최종 팩은 수땡 `f2r-sutteang-v3`, 리땡 `f2r-rritteang-v4`. 엔진은 소스를 읽지 않고 파일 형식, HTTP, 화면으로만 확인했다. 그림·레이어·팩·스크린샷은 저장소에 넣지 않는다(`artifacts/`).

## 1. 방법: 레이어를 통째로 그리고, 정합하고, 조립하고, 점검한다

파츠가 다른 파츠 뒤로 이어지는 곳이 있으면 **처음부터 통째로 그린 그림**을 씁니다. 평평한 그림 한 장을 잘라 스크립트로 메우지 않습니다.

### 1) 준비하는 그림

리땡(`builder: "full"`, `char_full.py`, 설정 `config/rritteang-full.json`)은 다음을 썼다.

| 그림 | 쓰는 파츠 |
| --- | --- |
| 분리 파츠(받은 것) | 머리: 후드·리본·핀·눈 위 앞머리·얼굴·눈·안경·입·후드 뒤 테두리 |
| 정리 시트의 선 전신 | 치마·다리·신발 |
| 통째로 그린 레이어 `body` | 후드티·팔·카라 |
| 통째로 그린 레이어 `front` | 눈 아래 앞머리·옆머리 |
| 통째로 그린 레이어 `rear` | 뒷머리 |

### 2) 그리기 (Qwen-Image-Edit-2511, 로컬 ComfyUI)

```sh
python tools/characters/register_layers.py prepare --figure front3x-cut.png --sheet concept-sheet.png --dir WHOLE
python tools/characters/qwen_edit.py --jobs WHOLE/jobs.json --comfy-dir <ComfyUI>
```

- 지시문은 `prompts/whole_{body,front,rear}.txt`다. 한 레이어에 파츠 하나만 그리게 한다.
- 몸은 초록 배경, 머리카락은 흰 배경이 잘 빠진다.
- 레이어당 시드 몇 개면 충분했다(리땡은 3개 안에서 골랐다). 눈으로 고른다.
- 12 GB VRAM / 32 GB RAM에서는 ComfyUI를 `--disable-pinned-memory --disable-async-offload --reserve-vram 1.0`로 띄운다. 한 장에 약 50~60초.

### 3) 정합

```sh
python tools/characters/register_layers.py register --figure front3x-cut.png --sheet concept-sheet.png --dir WHOLE --body 2 --front 1 --rear 2
```

선을 상관시켜 그린 레이어를 전신 캔버스에 맞춘다(`layer_{body,front,rear}.png`). 겹쳐서 눈으로 확인한다.

### 4) 조립

```sh
python tools/characters/build.py --config tools/characters/config/rritteang-full.json \
  --drawing front3x.png --crop parts=<받은 파츠> --crop whole=WHOLE --out <out>
```

`<out>/packs/<id>/{src,public}/characters/<id>`를 엔진 폴더의 같은 위치에 복사한다.

조립에서 지키는 것:

- 옆머리는 눈·안경 아래 순번(`after`)에 둔다. 관자놀이 덮개가 렌즈 위에 올라오면 붓 자국처럼 보인다.
- 앞머리 파츠는 관자놀이에서 가운데로 매끄럽게 내려 끝낸다(`fringe`). 구간을 나눠 자르면 곧은 선이 남는다.
- **팔과 몸통은 겹치는 곳이 둘 다 완전해야 한다.** 팔은 소매 윤곽 다각형(`sleeve`)으로 커프까지 온전히 따고, 몸통은 소매 밑에도 옷과 옆선을 이어 그린다(`trunkSide`). 팔을 들면 사용자에게 보인다.
- 옆선처럼 코드로 긋는 선은 칠하는 영역과 같은 곡선을 촘촘히 찍는다. 점이 성기면 톱니가 된다.
- 얼굴 뒤 카라는 평평한 그늘색으로 채우고 목 선을 다시 긋는다.
- 후드 옆이 머리에서 벌어진 곳은 안감(`hoodLining`)을 **앞 후드 파츠**에 머리카락 밑으로 넣는다. 뒤 파츠(`headdress_back`)에 넣으면 고개를 돌릴 때 테두리 밖으로 삐져나온다.
- 그린 색은 시트의 천 색·머리 색 중앙값에 맞춘다.
- 시트 종이의 흰 테두리는 지우되, 손가락은 테두리보다 가늘어서 살색(따뜻한 색)은 남긴다.

### 5) 점검 (팩을 만들 때마다)

```sh
python tools/characters/partsheet.py <팩 public 폴더> parts.jpg [id,id,...]
node tools/characters/shots.mjs --engine <엔진> --char <id> --out <dir> [--poses poses.json]
python tools/characters/contact.py --out sheet.png <png...>   # --crop x0,y0,x1,y1로 확대
node tools/characters/shots.mjs --engine <엔진> --char <id> --out <dir> --record 1 --motion 26
```

- 파츠 시트: 떨어진 조각, 곧게 잘린 선, 구멍, 정수리 두 개.
- 자세: rest, x ±20·±30, y ±30, z, 웃음, 눈 0.25·0.5, 입 모양, **팔 -1·0·+0.5·+1**.
- 머리와 어깨는 **중간 톤 배경에서 2배**로 본다. 흰 테두리와 얼룩은 흰 배경이나 축소 화면에서 안 보인다.
- 녹화 앞부분에는 엔진의 기본 캐릭터가 남는다. 16초 영상은 길게 녹화한 뒤 끝 16초를 잘라 쓰고, 첫 프레임을 확인한다.
- 엔진이 스스로 눈을 깜빡인다. `shots.mjs`는 세 번 찍어 고르지만, 그래도 눈이 감기면 그 자세만 다시 찍는다.

## 2. 정렬된 파츠 세트를 받은 경우 (`builder: "sutteang2"`, `char_sutteang2.py`)

수땡은 정면 마스터(864×1152), 정렬 레이어, 크롭 상자가 있는 큰 원본을 받아 마스터를 3배로 키운 캔버스에 올렸다(`config/sutteang3.json`). 받은 레이어가 통째로 그려져 있으면 그리기와 정합 단계가 필요 없다.

- 얼굴·눈·입·머리카락은 `raw/`의 큰 원본을 크롭 상자에 맞춰 놓고, 몸·팔·뒷머리는 정렬 레이어를 키운다. 거의 투명한 점(알파 8 이하)은 버린다.
- 속눈썹과 감은 눈은 앞머리 위에 그린다.
- 고개를 돌릴 때 옆머리를 얼굴 뒤로 보내는 `zShiftByAngleX`는 쓰지 않는다. 임계각에서 한 번에 바뀌어 머리가 튀고, 빼는 편이 X +30에서도 맨 가장자리가 없었다.
- 나중에 다시 받은 그림은 설정의 `raws`로 바꿔 끼운다(알파 8 이하는 버림). 귀는 `ears`(양쪽 한 장, `face_base` **뒤**에 그려 머리 틈으로만 살짝 보이게 한다), 반짝이 눈은 `raws.starry`(`eye_S_starry` 레이어, 눈동자 위에 그리고 흰자로 클립)다.
- 반짝이 눈은 정지 상태에서는 숨고 표정 `surprised`에서 나온다. 엔진은 모르는 표정 이름도 오류 없이 받으므로 화면으로 확인한다.
- 접힌 카라는 몸에서 따로 떼어 소매 위에 덮고, 소매는 카라 위쪽을 잘라 맨 어깨를 남긴다.
- U·O 입에는 `mouth_pout`, 이는 `mouth_teeth`(`mouth_cavity`로 클립)가 필요하다.

## 3. 엔진에서 확인한 것

### 팩과 실행

- `pack.json`의 `render.bangsShadow`는 필수다. 없으면 `Invalid render.bangsShadow config`로 로드되지 않는다.
- 팩 파일을 쓴 뒤에는 개발 서버를 다시 시작해야 `rig.json`이 서빙된다.
- 첫 화면의 기본 캐릭터가 로드되는 중에 `characterId`를 바꾸면 기본 캐릭터가 남을 수 있다. 캡처 도구는 8초 기다린 뒤 전환한다.
- 팔은 `arm_L`/`arm_R` 파츠가 있으면 `ParamArmL`/`ParamArmR`로 움직인다.
- 롤(`ParamAngleZ`)은 머리뿐 아니라 몸 전체를 함께 기울인다.

### rig.json 배율과 faceTurn (앱의 팩 내보내기에도 필요하다)

- 엔진의 움직임 폭은 캔버스 픽셀 값이고 눈 사이 거리 40~120쯤에 맞춰져 있다. 큰 캔버스를 그대로 쓰면 흔들림과 이동이 그 배수만큼 약해진다.
- `rig.json`의 캔버스·피벗·중심·범위를 눈 사이 거리 약 115가 되게 줄여 적는다. 파츠 PNG는 원래 해상도 그대로 둔다.
- 3D 머리 면은 `faceTurn`이 있어야 켜진다: `"faceTurn": {"chinHeight": (턱 y - 눈높이 y) / 눈 사이 거리}`, 범위 0.5~1.5.

### 파츠

- 목은 `body_inner`(피벗 `neckPivot`)와 옷으로 나눈다. `headPivot`은 턱 끝 아래 중앙, `neckPivot`은 그보다 아래다.
- 긴 뒷머리를 한 장으로 두면 고개를 기울일 때 판처럼 돈다. 어깨 아래를 별도 겹(`back_hair_low`)으로 둔다.
- 움직이면 뒷머리가 얼굴과 반대로 밀려 이마 위에 틈이 난다. 얼굴 파츠에도 정수리 머리를 깔고, 귀는 얼굴 뒤 파츠로 뗀다.
- 눈 0.25의 흐린 겹침은 엔진의 동작이다(기본 팩 `sori`도 같다).
- 입: 정지 상태에는 `mouth_closed`, 열면 `mouth_cavity` + `mouth_tongue`(cavity로 클립) + `mouth_lip_open`.
- 감은 눈: 그려 넣은 `eye_S_closed` + `render.lashBend: false`면 감은 선이 그린 그대로 나온다. 속눈썹 픽셀은 움직이는 속눈썹 파츠에만 둔다.

## 4. 잘 안 된 것

- **원본 한 장을 잘라 기워 쓰기.** 어깨 얼룩, 뭉툭한 머리끝, 렌즈 위 잔상, 곧게 잘린 선이 고칠 때마다 다시 나왔다.
- **가려진 면을 코드로 채우기**(정수리, 머리끝, 눈 밑 피부, 뒷머리 돔). 얼룩이 지거나 도형처럼 보인다.
- **전체 그림 한 번의 자동 분해(Ming 11겹)**만으로 팩 만들기. 가닥이 옷에 붙어 나온다. 좁게 잘라 다시 분해하면 나아지지만 통째로 그린 레이어만 못했다.
- **"가려진 부분까지 그려 달라"(complete) 프롬프트와 포즈 참고 방식.** 캐릭터가 달라졌다.
- **코드로 그린 열린 입.** 원화보다 진하고 도형처럼 보인다.

이 방식들의 조립기(`char_sutteang.py`, `char_master.py`, `char_chibi.py`, `char_layers.py`)와 보조 도구(`build.mjs`, `eyes.py`, `mouth.py`, `hair.py`, `split_jobs.py`, `recut.py`, `face_refine.py`, `reframe.py`, `despill.py`, `master_clean.py`)는 `tools/characters/`에 남아 있지만 최종 두 팩의 조립기는 아니다(`lib.py`, `build.py`는 계속 쓴다).

## 5. 정면 마스터를 새로 그릴 때

원본은 캐릭터 참고로만 쓰고 Live2D용 정면 마스터를 새로 그려 사용자가 고른 뒤 분리한다. `tools/characters/qwen_edit.py`를 쓴다.

- "머리는 화면의 40%", "고개를 똑바로" 같은 지시는 잘 안 먹는다. `reframe.py`로 확대·이동·회전한 뒤 그 결과를 다시 편집시키면 정확하다.
- 초록 배경에 머리를 그리면 끝이 연두색으로 번진다. `despill.py`로 되돌린다.
- 원본에서 손에 가려진 부분(옷깃 등)은 시드마다 다르게 지어내므로 고를 때 따로 본다.
- 마스터에는 온전한 정수리, 완결된 머리끝, 몸에서 떨어진 팔, 중립 입, 정면 대칭 머리가 있어야 한다.

## 6. 아직 정하지 않은 것

- 어디까지 자동으로 하고 무엇을 캐릭터별 입력(좌표, 다각형)으로 받을지, 앱에 넣을 순서.
- 통째로 그리기 방식을 머리(눈·입·안경)까지 적용하는 것은 시험하지 않았다. 리땡의 머리는 받은 파츠를 썼다.
