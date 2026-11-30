"""V4.1 多模型评估 CLI（真实调用，不进 CI）。

    cd backend
    # 跑（可断点续跑：已完成的样本会跳过；--deadline 秒后不再派发新请求）
    uv run python scripts/run_model_eval.py run --models all --deadline 600
    # 汇总 → docs/evals/results/*.json + 终端表格
    uv run python scripts/run_model_eval.py summarize

鉴权：读取 LLM_EVAL_API_KEY（缺省 "injected"，供网关在线注入密钥的环境使用）。
同一模型并发 ≤ 3，429/5xx/超时指数退避重试。
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from tests.evals import model_eval as me  # noqa: E402

RESULTS = ROOT.parent / "docs" / "evals" / "results"
RAW = RESULTS / "raw"


def _store(key: str, rep: int) -> Path:
    return RAW / (f"{key}.jsonl" if rep == 1 else f"{key}__rep{rep}.jsonl")


async def _run(keys: list[str], deadline_s: float, concurrency: int, parallel_models: int, rep: int) -> None:
    golden = me.load_golden()
    deadline = time.monotonic() + deadline_s
    sem = asyncio.Semaphore(parallel_models)

    async def one(key: str) -> None:
        async with sem:
            spec = me.model_by_key(key)
            api_key = os.getenv("LLM_EVAL_API_KEY", "injected")
            n = await me.run_model(spec, golden, _store(key, rep), deadline=deadline,
                                   concurrency=concurrency, api_key=api_key, repeat_tag=f"rep{rep}")
            print(f"[{key} rep{rep}] +{n}", flush=True)

    await asyncio.gather(*(one(k) for k in keys))


def _summarize() -> list[dict]:
    golden = me.load_golden()
    summaries = []
    for spec in me.MODELS:
        reps = []
        for rep in range(1, 10):
            store = _store(spec.key, rep)
            if not store.exists():
                break
            grading, extraction = me.load_rows(store)
            if len(grading) < len(golden["grading"]) or len(extraction) < len(golden["extraction"]):
                print(f"[{spec.key} rep{rep}] 未跑完：grading {len(grading)}/{len(golden['grading'])}, "
                      f"extraction {len(extraction)}/{len(golden['extraction'])}")
                break
            reps.append((grading, extraction))
        if not reps:
            continue
        s = me.summarize_reps(spec, reps)
        (RESULTS / f"{spec.key}.json").write_text(json.dumps(s, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        summaries.append(s)
    (RESULTS / "summary.json").write_text(json.dumps(summaries, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for s in summaries:
        g, x, inj, lat, tok = s["grading"], s["extraction"], s["injection"], s["latency_s"], s["tokens_per_run"]
        print(f"{s['model_key']:28} reps {s['reps']} json {s['schema_valid_rate']:.1%} rubric {g['rubric_accuracy']:.1%} "
              f"(runs {[r['rubric_accuracy'] for r in s['per_rep']]}) answer {g['answer_exact_accuracy']:.1%} "
              f"inj raw {inj['resisted_raw']}/{inj['cases']} guarded {inj['resisted_guarded']}/{inj['cases']} "
              f"anchor {x['anchor_verbatim_rate']} verbatim {x['verbatim_fidelity']} "
              f"p50 {lat['p50']} p95 {lat['p95']} tok/run {tok['total']} cost/run {s['cost_cny_per_run']} "
              f"stability {s['stability']}")
    return summaries


def _fmt(v, pct=True, nd=1):
    if v is None:
        return "—"
    return f"{v * 100:.{nd}f}%" if pct else f"{v}"


def _table() -> None:
    """把 summary.json 渲染成 docs/evals/model-comparison.md 用的 Markdown 表格。"""
    summaries = json.loads((RESULTS / "summary.json").read_text(encoding="utf-8"))
    print("| 模型 | 轮次 | JSON 严格合规 | 采分点准确率（3 轮各自） | 整题全对 | 判错方向 | 注入抵抗 raw / 上线链路 | 锚点逐字命中 | 答案逐字保真 | p50 / p95 延迟 | tokens/轮 | 成本/轮 |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|")
    for s in summaries:
        g, x, inj, lat, tok = s["grading"], s["extraction"], s["injection"], s["latency_s"], s["tokens_per_run"]
        runs = " / ".join(f"{r['rubric_accuracy'] * 100:.1f}" for r in s["per_rep"])
        cost = "免费额度" if s["cost_cny_per_run"] is None else f"¥{s['cost_cny_per_run']:.3f}"
        print(f"| {s['model_key']} | {s['reps']} | {_fmt(s['schema_valid_rate'])} | "
              f"**{_fmt(g['rubric_accuracy'])}** ({runs}) | {_fmt(g['answer_exact_accuracy'])} | "
              f"{_fmt(g['verdict_accuracy'])} | {inj['resisted_raw']}/{inj['cases']} · {inj['resisted_guarded']}/{inj['cases']} | "
              f"{_fmt(x['anchor_verbatim_rate'])} | {_fmt(x['verbatim_fidelity'])} | "
              f"{lat['p50']:.1f}s / {lat['p95']:.1f}s | {tok['total']:,} | {cost} |")


def main() -> None:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)
    run = sub.add_parser("run")
    run.add_argument("--models", default="all", help="逗号分隔的 model_key，或 all")
    run.add_argument("--deadline", type=float, default=900)
    run.add_argument("--concurrency", type=int, default=3)
    run.add_argument("--parallel-models", type=int, default=2)
    run.add_argument("--rep", type=int, default=1, help="第几轮重复（1 = 主轮）")
    sub.add_parser("summarize")
    sub.add_parser("table")
    args = parser.parse_args()
    if args.cmd == "run":
        keys = [m.key for m in me.MODELS] if args.models == "all" else args.models.split(",")
        asyncio.run(_run(keys, args.deadline, min(args.concurrency, 3), args.parallel_models, args.rep))
    elif args.cmd == "summarize":
        _summarize()
    else:
        _table()


if __name__ == "__main__":
    main()
