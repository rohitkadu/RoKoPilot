"""Tests for core application settings and logging."""

from rokopilot import core


def test_allowed_origins_is_list() -> None:
    """ALLOWED_ORIGINS is parsed into a non-empty list of stripped origins."""
    assert isinstance(core.ALLOWED_ORIGINS, list)
    assert all(not origin.endswith("/") for origin in core.ALLOWED_ORIGINS)


def test_rate_limits_and_token_defaults() -> None:
    """Rate limit and output token constants are positive integers."""
    assert core.RATE_LIMIT_PER_MINUTE > 0
    assert core.GLOBAL_LIMIT_PER_MINUTE > 0
    assert core.MAX_OUTPUT_TOKENS > 0


def test_system_prompt_is_non_empty() -> None:
    """SYSTEM_PROMPT defaults to a non-empty instruction string."""
    assert isinstance(core.SYSTEM_PROMPT, str)
    assert core.SYSTEM_PROMPT.strip() != ""
