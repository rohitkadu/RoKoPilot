"""Extraction eval against real models.

uv run python evals/run.py              all cases
uv run python evals/run.py --limit 5    quick check
"""

import argparse
import asyncio
import json
import sys
from pathlib import Path

from rokopilot import core, extraction, llm
from rokopilot.domains import insurance  # noqa: F401

HERE = Path(__file__).parent
MIN_ACCURACY = 0.90
MIN_ACCEPTED_ACCURACY = 0.95  # fields that skip human review must be nearly always right


def same(expected: object, actual: object) -> bool:
    if isinstance(expected, str) and isinstance(actual, str):
        return extraction.normalise(expected) == extraction.normalise(actual)
    return expected == actual


async def main(limit: int | None, delay: float) -> int:
    domain = core.DOMAINS["insurance"]
    lines = (HERE / "datasets" / "insurance_claims.jsonl").read_text(encoding="utf-8")
    cases = [json.loads(line) for line in lines.splitlines()][:limit]
    correct = {f.name: 0 for f in domain.fields}
    accepted = accepted_correct = errors = 0

    for case in cases:
        messages = [
            {"role": "system", "content": extraction.build_prompt(domain)},
            {"role": "user", "content": f"<document>\n{case['text']}\n</document>"},
        ]
        try:
            reply, model = await llm.complete_json(llm.extraction_models("text"), messages)
            result = extraction.assess(domain, reply, case["text"], model)
        except (RuntimeError, extraction.DocumentError) as exc:
            errors += 1
            print(f"{case['id']}: ERROR {exc}")
            continue
        wrong = []
        for field in result.fields:
            ok = same(case["expected"][field.name], field.value)
            correct[field.name] += ok
            if not field.issue:
                accepted += 1
                accepted_correct += ok
            if not ok:
                wrong.append(f"{field.name}={field.value!r}")
        print(f"{case['id']}: {'ok' if not wrong else 'WRONG ' + ', '.join(wrong)} [{model}]")
        await asyncio.sleep(delay)  # stay inside free-tier rate limits

    total = len(cases)
    accuracy = sum(correct.values()) / (total * len(domain.fields))
    accepted_accuracy = accepted_correct / accepted if accepted else 0.0
    report = {
        "cases": total,
        "errors": errors,
        "field_accuracy": round(accuracy, 3),
        "accepted_accuracy": round(accepted_accuracy, 3),
        "auto_accept_rate": round(accepted / (total * len(domain.fields)), 3),
        "per_field": {k: round(v / total, 3) for k, v in correct.items()},
    }
    print(json.dumps(report, indent=2))
    (HERE / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    passed = accuracy >= MIN_ACCURACY and accepted_accuracy >= MIN_ACCEPTED_ACCURACY
    print("PASS" if passed else "FAIL")
    return 0 if passed else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int)
    parser.add_argument("--delay", type=float, default=8)
    args = parser.parse_args()
    sys.exit(asyncio.run(main(args.limit, args.delay)))
