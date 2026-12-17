# 나중 계획: VTube Studio 모델 내보내기

상태: 보류. 작업 브랜치 `jinhoOps/vts-export`는 2026-12-17에 오너 결정으로 지웠다. 다시 할 때 이 문서와 아래 보관본에서 시작한다.

## 무엇을 했나

- 만들기 화면의 내보내기에 「VTube Studio 모델」을 더했다. flat2rig가 리깅용 패키지(레이어 PSD와 설명 파일)를 쓰고, 사용자가 따로 받는 MIT 라이선스 langcore-vts-kit가 PSD2Live(GPL)를 돌려 리깅된 `.moc3` VTS 모델을 만든다.
- flat2rig는 moc3·cmo3를 직접 쓰지 않는다(닫힌 형식). kit, PSD2Live, Cubism Core는 함께 배포하지 않고 사용자가 받는다.
- 내보낸 뒤 사용법 안내 창을 띄우고 「다시 보지 않기」를 둔다.
- PSD의 보이지 않는 알파 찌꺼기를 지워 kit의 아틀라스 가장자리 검사를 통과하게 했다.
- 주요 파일: `src/engine-pack/vts.ts`, `src/engine-pack/vts/`(README-ko, NOTICE, get-vts-kit.py), `src/app/modals/VtsGuideModal.tsx`, `src/app/vtsGuideStore.ts`, `scripts/vts-export.mjs`, `tests/vtsPackage.test.ts`.

## 왜 보류했나

- 두 시험 캐릭터 모두 변환과 kit 검사는 통과했지만, PSD2Live가 만드는 리그는 flat2rig 리그와 달라 앱 미리보기와 움직임이 다르다(고개를 많이 돌릴 때 안경·모자 뒤가 깨짐, 눈 흰자, 눈 감기에 웃는 눈 호가 보임).
- VTube Studio 안에서 직접 확인하지 못했다. 오너가 2026-12-16에 "VTS 확인은 나중에, 지금은 LangCore 방송에 집중"으로 정했다.
- 그 사이 main이 많이 바뀌어(내보내기·모달·엔진 팩 코드) 브랜치가 main과 충돌한다.

## 되살리는 법

- 마지막 커밋: `6ad55b6e8488b74a0d8ec1e798a943f45a038a0a` (그 앞 `310fd5dc5926e1885625b1f3929035e9f8bf1379`), main `c884ad9`에서 갈라짐. 원격에는 올린 적이 없다.
- 오너 PC에 보관: 로컬 태그 `archive/vts-export`(push하지 않음)와 번들 `artifacts/archive/vts-export.bundle`.
  - `git fetch artifacts/archive/vts-export.bundle archive/vts-export:refs/heads/vts-export-revive` 또는 `git branch vts-export-revive archive/vts-export`
- 지금 main 위에 다시 맞출 때는 내보내기 모달·`useExports`·`engine-pack/index.ts` 충돌을 직접 풀어야 한다. 그대로 합치기보다 위 파일 목록을 보고 새로 옮기는 편이 낫다.
- 다시 시작하면 먼저 VTube Studio에서 실제로 열어 보고, PSD2Live 리그와 앱 미리보기 차이를 안내 창에 분명히 적는다.
