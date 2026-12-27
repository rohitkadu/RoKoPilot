"""Health insurance claims: the fields to extract and the business rules."""

from typing import Any

from rokopilot.core import Domain, FieldSpec, register_domain


def check(values: dict[str, Any]) -> dict[str, str]:
    issues: dict[str, str] = {}
    admitted, discharged = values.get("admission_date"), values.get("discharge_date")
    if admitted and discharged and discharged < admitted:
        issues["discharge_date"] = "Discharge is before admission"
    amount = values.get("total_amount")
    if amount is not None and amount <= 0:
        issues["total_amount"] = "Amount must be greater than zero"
    return issues


register_domain(
    Domain(
        id="insurance",
        label="Health insurance claim",
        document_type="hospital bill or health insurance claim document",
        fields=(
            FieldSpec("patient_name", "text", "Full name of the patient"),
            FieldSpec("policy_number", "text", "Insurance policy number"),
            FieldSpec("hospital_name", "text", "Name of the hospital"),
            FieldSpec("diagnosis", "text", "Primary diagnosis"),
            FieldSpec("admission_date", "date", "Date of admission"),
            FieldSpec("discharge_date", "date", "Date of discharge"),
            FieldSpec("total_amount", "amount", "Final total billed amount in rupees"),
        ),
        check=check,
        rag_prompt=(
            "Focus strictly on policy wording, waiting periods, exclusions, deductibles, "
            "co-pay clauses, and claim eligibility. Quote exact amounts and dates."
        ),
    )
)
