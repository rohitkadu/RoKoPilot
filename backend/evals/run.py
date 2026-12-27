"""Evaluation runner executed locally and in CI."""

import json
from pathlib import Path

DATASETS_DIR = Path(__file__).parent / "datasets"


def load_dataset(path: Path) -> list[dict[str, object]]:
    """Load non-empty JSONL evaluation records from disk."""
    records: list[dict[str, object]] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        records.append(json.loads(stripped))
    return records


def main() -> int:
    """Validate available eval datasets and print a summary."""
    dataset_files = sorted(DATASETS_DIR.glob("*.jsonl"))
    if not dataset_files:
        print("No eval datasets found.")
        return 0

    total_cases = 0
    for file_path in dataset_files:
        cases = load_dataset(file_path)
        total_cases += len(cases)
        print(f"Loaded {len(cases)} case(s) from {file_path.name}")

    print(f"Eval runner ready ({total_cases} total case(s)).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
