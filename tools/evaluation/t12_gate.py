"""T12 automated verification gate aggregator across layered and single-image runs.

Usage:
  python -I tools/evaluation/t12_gate.py \
    --out artifacts/t12 \
    --run himikan-truth=artifacts/t12/himikan-truth \
    --run st-himikan=artifacts/t12/st-himikan \
    --run st-sutteang=artifacts/t12/st-sutteang \
    --run default-himikan=artifacts/t12/default-himikan \
    --run default-ritteang=artifacts/t12/default-ritteang \
    --run default-sutteang=artifacts/t12/default-sutteang \
    --rest-check himikan-truth=artifacts/t12/himikan_rest_check.json \
    --photocraft artifacts/b6/photocraft/result.json
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path


def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--run", action="append", default=[])
    ap.add_argument("--rest-check", action="append", default=[])
    ap.add_argument("--photocraft", default=None)
    args = ap.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    rest_checks: dict[str, dict] = {}
    for item in args.rest_check:
        name, path = item.split("=", 1)
        p = Path(path)
        if p.exists():
            rest_checks[name] = load_json(p)

    photocraft = load_json(Path(args.photocraft)) if args.photocraft and Path(args.photocraft).exists() else None

    datasets = []
    for item in args.run:
        name, dir_str = item.split("=", 1)
        run_dir = Path(dir_str)
        stats = load_json(run_dir / "stats.json")
        gate = stats.get("t12Gate", {})
        seam_cov = stats.get("seamCoverage", {})
        exposure = stats.get("exposure", {})
        eye_seal = stats.get("eyeSeal", {})
        entry = {
            "name": name,
            "runDir": str(run_dir).replace("\\", "/"),
            "provider": stats.get("provider"),
            "width": stats.get("width"),
            "height": stats.get("height"),
            "parts": stats.get("parts"),
            "elapsedMs": stats.get("elapsedMs"),
            "totalSeamHoles": seam_cov.get("holes"),
            "totalLowerMisses": seam_cov.get("lowerMisses"),
            "exposureHolePxTotal": exposure.get("holes", {}).get("holePxTotal"),
            "exposureHolePxMax": exposure.get("holes", {}).get("holePxMax"),
            "eyeSealRowsWithDefect": eye_seal.get("rowsWithDefect"),
            "t12Gate": gate,
            "restCheck": rest_checks.get(name),
        }
        datasets.append(entry)

    summary = {
        "version": "t12-v1",
        "datasets": datasets,
        "photocraft": photocraft,
        "unverifiedByAutomation": [
            "사람의 원화별 모션 육안 판정",
            "Windows WebView2 데스크톱 앱 실화면 동작·성능(60초 p95≤33ms)",
            "실제 Live2D Cubism Editor `.psd` 가져오기",
        ],
    }
    (out_dir / "summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    lines = [
        "# T12 5대 모션·이음새 + 원본감 자동 검증 보고서",
        "",
        "| 데이터셋 | 경로(provider) | 1 정지(alpha>2 / mouth>5) | 2 얼굴-목 holes | 3 눈 누출(화면/기하/틈) | 4 머리카락 holes | 5 이중 선화(교차/평행) | 6 원본감 ΔE00(정답 / 홀드아웃 / 레이어연속) | PARAM_DEFS | 자동 게이트 상태 |",
        "| --- | --- | --- | ---: | --- | ---: | --- | --- | :---: | --- |",
    ]

    for ds in datasets:
        g = ds.get("t12Gate", {})
        rn = g.get("restNaturalness", {})
        fn = g.get("faceNeckOpposing", {})
        es = g.get("eyeSeal", {})
        hm = g.get("hairMotionGaps", {})
        dl = g.get("doubleLineAndHalo", {})
        ef = g.get("exposureFidelity", {})
        pr = g.get("paramRanges", {})

        rest_s = f"{rn.get('alphaGt2Px', '?')} / {rn.get('mouthRgbGt5Px', '?')}"
        fn_s = f"{fn.get('holes', '?')}"
        eye_s = f"{es.get('screenLeakPxTotal', '?')} / {es.get('geometricLeakPxTotal', '?')} / {es.get('gapExcessPxTotal', '?')}"
        hair_s = f"{hm.get('holes', '?')}"
        dl_s = f"{dl.get('crossLayerDoublePx', '?')} / {dl.get('seamParallelTexels', '?')}"
        if ef.get("available"):
            t_de = f"{ef['truthMeanDe00']:.2f}" if ef.get("truthMeanDe00") is not None else "—"
            h_de = f"{ef['holdoutMeanDe00']:.2f}" if ef.get("holdoutMeanDe00") is not None else "—"
            lb_de = f"{ef['layerBandMeanDe00']:.2f}" if ef.get("layerBandMeanDe00") is not None else "—"
            fid_s = f"{t_de} / {h_de} / {lb_de}"
        else:
            fid_s = "미측정"
        pr_s = "유지" if pr.get("preserved") else "축소"
        status = g.get("status", "unknown")
        lines.append(
            f"| `{ds['name']}` | `{ds['provider']}` | {rest_s} | {fn_s} | {eye_s} | {hair_s} | {dl_s} | {fid_s} | {pr_s} | `{status}` |"
        )

    lines.extend(["", "## 항목별 미통과 및 잔여 결함 원인", ""])
    for ds in datasets:
        g = ds.get("t12Gate", {})
        fails = g.get("failingCriteria", [])
        rc = ds.get("restCheck")
        rc_note = ""
        if rc and "restVsFloatOver" in rc:
            ro = rc["restVsFloatOver"]
            rc_note = f" (b4_rest_check dE00Gt5={ro.get('dE00Gt5')}, dE00Mean={ro.get('dE00Mean')})"
        lines.append(
            f"- `{ds['name']}` (`{g.get('status')}`): failing={fails or '없음'}, totalSeamHoles={ds.get('totalSeamHoles')}, exposureHolePxTotal={ds.get('exposureHolePxTotal')}{rc_note}"
        )

    if photocraft:
        lines.extend(
            [
                "",
                "## PhotoCraft PSD 확인 결과",
                "",
                f"- `art.psd` 열기: {photocraft.get('artPsdOpen')}",
                f"- PhotoCraft 저장: {photocraft.get('artPsdSave')}",
                f"- `cubism_export.psd` 열기: {photocraft.get('cubismPsdOpen')}",
                f"- 다시 가져오기 결과: `{photocraft.get('reimportReport')}`, landmarksPreserved=`{photocraft.get('landmarksPreserved')}`",
            ]
        )

    lines.extend(
        [
            "",
            "## 미검증 항목 (사람 확인 필요)",
            "- 원화별 모션 렌더 사람 육안 판정",
            "- Windows Tauri WebView2 실화면 실행 및 60초 재생 성능(`p95 ≤ 33ms`)",
            "- 실제 Live2D Cubism Editor `.psd` 가져오기",
        ]
    )

    (out_dir / "REPORT.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
