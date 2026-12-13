import io
import wave

import httpx
import pytest

from mitra.providers.tts import RoboVoiceTTS


def wav(rate: int = 8000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(b"\x00\x00" * rate)
    return buf.getvalue()


@pytest.mark.asyncio
async def test_robo_voice_posts_text_and_converts_wav_to_16khz_pcm():
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, content=wav(), headers={"content-type": "audio/wav"})

    tts = RoboVoiceTTS("http://voice")
    tts._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    output = b"".join([chunk async for chunk in tts.synthesize("Hello", "en-IN")])
    assert seen[0].url.path == "/speak"
    assert b"text=Hello" in seen[0].content
    assert len(output) == 16000 * 2
    await tts._client.aclose()
