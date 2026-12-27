"""Tests for core application settings and logging."""

from rokopilot.core import Settings


def test_default_settings() -> None:
    """Default settings expose sensible local development values."""
    cfg = Settings()
    assert cfg.app_name == "RoKoPilot"
    assert "http://localhost:5173" in cfg.cors_origin_list


def test_cors_origin_parsing() -> None:
    """Comma-separated CORS origins are stripped and filtered."""
    cfg = Settings(cors_origins="http://localhost:5173, https://app.example.com, ")
    assert cfg.cors_origin_list == ["http://localhost:5173", "https://app.example.com"]
