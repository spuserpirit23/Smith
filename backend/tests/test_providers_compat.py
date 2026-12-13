"""OpenAI-compatible providers drop an unsupported reasoning_effort instead of failing."""
import httpx
import pytest

from mitra.providers.base import ChatMessage
from mitra.providers.llm import OpenAICompatLLM
from mitra.providers.vision import OpenAICompatVision


def _transport(seen):
    def handler(req: httpx.Request) -> httpx.Response:
        import json
        body = json.loads(req.content)
        seen.append(body)
        if "reasoning_effort" in body:
            return httpx.Response(400, json=[{"error": {"code": 400, "message": "invalid argument"}}])
        if body.get("stream"):
            sse = 'data: {"choices":[{"delta":{"content":"Four."}}]}\n\ndata: [DONE]\n\n'
            return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"description": "A house.", "confidence": 0.9, "person_present": false}'}}]})
    return httpx.MockTransport(handler)


@pytest.mark.asyncio
async def test_llm_retries_without_reasoning_effort_and_remembers():
    seen = []
    llm = OpenAICompatLLM("http://x/v1", "k", "m", reasoning_effort="none")
    llm._client = httpx.AsyncClient(transport=_transport(seen))
    out = "".join([t async for t in llm.stream("sys", [ChatMessage("user", "2+2?")])])
    assert out == "Four." and len(seen) == 2 and llm.reasoning_effort == ""
    out = "".join([t async for t in llm.stream("sys", [ChatMessage("user", "again")])])
    assert out == "Four." and len(seen) == 3           # no wasted 400 the second time


@pytest.mark.asyncio
async def test_vision_retries_without_reasoning_effort():
    seen = []
    v = OpenAICompatVision("http://x/v1", "k", "m", reasoning_effort="none")
    v._client = httpx.AsyncClient(transport=_transport(seen))
    r = await v.describe(b"\xff\xd8jpeg", "What do you see?")
    assert r.description == "A house." and len(seen) == 2
