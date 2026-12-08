"""The rules endpoint serves each safety rule with its Arabic reason as one string."""

from fastapi.testclient import TestClient

from hunter.engine import safety

from .test_engine import offline  # noqa: F401  (pytest fixture)


def test_rules_have_arabic_reasons(offline):  # noqa: F811
    from hunter.app import app

    rules = TestClient(app).get("/api/rules").json()["rules"]
    assert rules and all(isinstance(r["reason_ar"], str) for r in rules)
    assert [r["reason_ar"] for r in rules] == [safety.AR[r["reason"]] for r in rules]
