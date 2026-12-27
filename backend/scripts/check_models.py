"""Send one tiny request to every configured model: uv run python scripts/check_models.py"""

import asyncio

from rokopilot import core, llm  # noqa: F401  (core loads .env)


async def main() -> None:
    for provider in llm.available_providers().values():
        for model in provider.models:
            try:
                messages = [{"role": "user", "content": "Say OK"}]
                reply = "".join([d async for d in llm.stream_chat(provider, model, messages, 512)])
                status = "OK   " if reply else "EMPTY"
                print(f"{status} {provider.id:11} {model}")
            except Exception as exc:  # noqa: BLE001 - report every failure
                print(f"FAIL  {provider.id:11} {model}  {str(exc)[:150]}")


if __name__ == "__main__":
    asyncio.run(main())
