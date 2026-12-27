import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from rokopilot import api, core, extraction, llm
from rokopilot.main import app

client = TestClient(app)
DOMAIN = core.DOMAINS["insurance"]
SOURCE = """Patient: Asha Rao
Policy No: HL-1001
Hospital: Sunrise Hospital
Diagnosis: Dengue fever
Admitted: 02-03-2026
Discharged: 06-03-2026
Total: Rs. 45,200"""


def reply(**changes):
    rows = {
        "patient_name": ("Asha Rao", "Patient: Asha Rao"),
        "policy_number": ("HL-1001", "Policy No: HL-1001"),
        "hospital_name": ("Sunrise Hospital", "Hospital: Sunrise Hospital"),
        "diagnosis": ("Dengue fever", "Diagnosis: Dengue fever"),
        "admission_date": ("2026-03-02", "Admitted: 02-03-2026"),
        "discharge_date": ("2026-03-06", "Discharged: 06-03-2026"),
        "total_amount": (45200, "Total: Rs. 45,200"),
    }
    data = {k: {"value": v, "confidence": 0.95, "evidence": e} for k, (v, e) in rows.items()}
    for name, change in changes.items():
        data[name] |= change
    return json.dumps(data)


def issues(result):
    return {f.name: f.issue for f in result.fields if f.issue}


def test_clean_document_needs_no_review():
    result = extraction.assess(DOMAIN, reply(), SOURCE, "fake")
    assert not result.needs_review


@pytest.mark.parametrize(
    "field, change",
    [
        ("total_amount", {"value": 99999}),  # value not in the evidence
        ("patient_name", {"evidence": "Patient: Someone Else"}),  # invented quote
        ("admission_date", {"value": "02/03/2026"}),  # wrong type
        ("diagnosis", {"confidence": 0.2}),
        ("policy_number", {"value": None}),
        ("discharge_date", {"value": "2026-03-01"}),  # business rule
    ],
)
def test_doubtful_fields_go_to_review(field, change):
    result = extraction.assess(DOMAIN, reply(**{field: change}), SOURCE, "fake")
    assert result.needs_review
    assert list(issues(result)) == [field]


def test_images_always_go_to_review():
    result = extraction.assess(DOMAIN, reply(), None, "fake")
    assert len(issues(result)) == len(DOMAIN.fields)


def test_invalid_model_output_is_rejected():
    with pytest.raises(extraction.DocumentError):
        extraction.assess(DOMAIN, "not json", SOURCE, "fake")


@pytest.fixture
def fake_model(monkeypatch):
    api._hits.clear()

    async def complete(refs, messages):
        return reply(), refs[0]

    monkeypatch.setattr(llm, "complete_json", complete)


def upload(data, name="claim.pdf"):
    return client.post("/api/extract/insurance", files={"file": (name, data)})


def test_image_upload(fake_model):
    response = upload(b"\x89PNG\r\n\x1a\n123", "claim.png")
    assert response.status_code == 200
    assert response.json()["needs_review"]


@pytest.mark.parametrize("data", [b"hello", b"%PDF-broken"])
def test_bad_files_are_rejected(fake_model, data):
    assert upload(data).status_code == 422


def test_large_file_is_rejected(fake_model, monkeypatch):
    monkeypatch.setattr(core, "MAX_UPLOAD_BYTES", 10)
    assert upload(b"x" * 11).status_code == 413


def test_core_never_imports_domains():
    root = Path(extraction.__file__).parent
    for path in root.glob("*.py"):
        if path.name != "main.py":  # main only wires the modules together
            assert "rokopilot.domains" not in path.read_text(encoding="utf-8"), path.name
