"""Phone web app: served at /app, and browsers authenticate via WebSocket subprotocols."""
import asyncio
import json

import pytest
import websockets

from mitra.providers.stt import MockSTT
from mitra.sim import speech_like


async def test_app_is_served(stack):
    r = await stack.http.get("/app/")
    assert r.status_code == 200 and "Mitra" in r.text and "app.js" in r.text
    for f in ("app.js", "mic-worklet.js", "manifest.webmanifest", "sw.js", "icon.svg"):
        assert (await stack.http.get(f"/app/{f}")).status_code == 200, f
    r = await stack.http.get("/", follow_redirects=False)
    assert r.status_code in (302, 307) and r.headers["location"] == "/app/"


async def test_browser_style_auth_and_ptt_turn(stack):
    secret = await stack.provision("phone-001")
    ws = await websockets.connect(stack.ws_url, max_size=2**20,
                                  subprotocols=["mitra.v1", "mitra-id.phone-001", f"mitra-secret.{secret}"])
    assert ws.subprotocol == "mitra.v1"
    await ws.send(json.dumps({"type": "hello", "version": 1, "fw": "web-0.1.0", "wake": "ptt",
                              "audio": {"codec": "pcm16", "sample_rate": 16000, "channels": 1,
                                        "frame_ms": 20, "playback_buffer_ms": 3000}}))

    async def next_json(kind, timeout=10):
        while True:
            m = await asyncio.wait_for(ws.recv(), timeout)
            if isinstance(m, str) and json.loads(m).get("type") == kind:
                return json.loads(m)

    hello = await next_json("hello")
    assert hello["wake"] == "ptt"
    MockSTT.script[:] = ["what is two plus two"]
    await ws.send(json.dumps({"type": "listen", "state": "start", "mode": "ptt"}))
    for i in range(0, len(speech_like(800)), 640):
        await ws.send(speech_like(800)[i:i + 640])
    await ws.send(json.dumps({"type": "listen", "state": "stop"}))
    stt = await next_json("stt")
    assert stt["text"] == "what is two plus two"
    await next_json("tts")
    await ws.close()


async def test_browser_style_auth_rejects_wrong_secret(stack):
    await stack.provision("phone-002")
    with pytest.raises(Exception):
        ws = await websockets.connect(stack.ws_url, subprotocols=["mitra.v1", "mitra-id.phone-002",
                                                                  "mitra-secret.wrong"])
        await asyncio.wait_for(ws.recv(), 5)   # server closes with 4401
