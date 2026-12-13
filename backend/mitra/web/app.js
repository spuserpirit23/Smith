// Mitra phone client: speaks protocol v1 over the same WebSocket as the robot (docs/PROTOCOL.md).
// The phone's mic, speaker and (optionally) camera stand in for the main board and ESP32-CAM.
"use strict";

const $ = (id) => document.getElementById(id);
const RATE = 16000;
const PLAYBACK_BUFFER_MS = 3000;          // browsers buffer generously; server paces to half of this
const store = {
  get(k, d = "") { try { return localStorage.getItem("mitra." + k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("mitra." + k, v); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem("mitra." + k); } catch { /* ignore */ } },
};

let ws = null, ctx = null, micNode = null, micStream = null, camStream = null, wakeLock = null;
let state = "offline", started = false, pttHeld = false, conversation = store.get("conv") === "1";
let cameraOn = store.get("cam") === "1";
let playEnd = 0, playing = false, gateUntil = 0, tailMs = 350, retry = 0, reconnectTimer = null;
let currentMitraMsg = null;

// ------------------------------------------------------------------ setup / credentials
function readLink() {
  // Pairing link: https://<server>/app/#id=phone-001&key=<secret>. The fragment never reaches
  // the server or its logs; we store it locally and remove it from the address bar.
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get("id") && h.get("key")) {
    store.set("id", h.get("id"));
    store.set("key", h.get("key"));
    history.replaceState(null, "", location.pathname);
  }
}
function haveCreds() { return store.get("id") && store.get("key"); }
function showSetup(show) {
  document.body.classList.toggle("needs-setup", show);
  $("devId").value = store.get("id");
  $("devSecret").value = "";
}
$("saveBtn").onclick = () => {
  const id = $("devId").value.trim(), key = $("devSecret").value.trim() || store.get("key");
  if (!id || !key) return alert("Enter the device ID and secret.");
  store.set("id", id); store.set("key", key);
  showSetup(false);
  if (started) connect();
};
$("forgetBtn").onclick = () => {
  if (!confirm("Remove this phone's Mitra credentials from this browser?")) return;
  store.del("id"); store.del("key"); disconnect(); showSetup(true);
};
$("settingsBtn").onclick = () => showSetup(!document.body.classList.contains("needs-setup"));

// ------------------------------------------------------------------ UI helpers
const STATUS = {
  offline: "Not connected", idle: "Ready", listening: "Listening…",
  processing: "Thinking…", responding: "Speaking…",
};
function setState(s) {
  state = s;
  document.body.dataset.state = s;
  $("status").textContent = !started ? "Tap Start to begin"
    : s === "idle" && !conversation ? "Hold the button and speak" : (STATUS[s] || s);
}
function setConn(on, text) {
  $("dot").classList.toggle("on", on);
  $("connText").textContent = text;
}
function log(kind, text) {
  const el = document.createElement("div");
  el.className = "msg " + kind;
  el.textContent = text;
  $("log").appendChild(el);
  while ($("log").children.length > 60) $("log").firstChild.remove();
  $("log").scrollTop = $("log").scrollHeight;
  return el;
}
function refreshToggles() {
  $("convBtn").classList.toggle("on", conversation);
  $("convBtn").setAttribute("aria-pressed", conversation);
  $("camBtn").classList.toggle("on", cameraOn);
  $("camBtn").setAttribute("aria-pressed", cameraOn);
  $("modeHint").textContent = conversation
    ? "Conversation mode: just talk. Mitra listens again after every reply."
    : "Hold the button and speak. Turn on Conversation to talk hands-free.";
  $("talk").textContent = !started ? "Start" : conversation ? "Tap to interrupt" : "Hold to talk";
}

// ------------------------------------------------------------------ audio
async function startAudio() {
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  await ctx.audioWorklet.addModule("mic-worklet.js");
  micStream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const src = ctx.createMediaStreamSource(micStream);
  micNode = new AudioWorkletNode(ctx, "mic-to-16k");
  micNode.port.onmessage = (e) => onMicFrame(e.data);
  src.connect(micNode);   // not connected to the speakers: no local echo
}
function onMicFrame(buf) {
  if (!ws || ws.readyState !== 1) return;
  const now = performance.now();
  if (playing || now < gateUntil) return;            // never send Mitra's own voice
  if (state === "listening" || pttHeld) ws.send(buf);
}
function playPcm(arrayBuf) {
  const pcm = new Int16Array(arrayBuf);
  if (!pcm.length) return;
  const audio = ctx.createBuffer(1, pcm.length, RATE);
  const ch = audio.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
  const node = ctx.createBufferSource();
  node.buffer = audio;
  node.connect(ctx.destination);
  const t = Math.max(ctx.currentTime + 0.04, playEnd);
  node.start(t);
  playEnd = t + audio.duration;
  playing = true;
}
function beep(freq, ms, vol = 0.25) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.value = freq;
  g.gain.value = vol;
  o.connect(g); g.connect(ctx.destination);
  const t = Math.max(ctx.currentTime + 0.02, playEnd);
  o.start(t); o.stop(t + ms / 1000);
  playEnd = t + ms / 1000;
  playing = true;
}
function whenDrained(extra) {
  // Report playback_done once the queued audio has played, after the mic-gate tail.
  const wait = Math.max(0, (playEnd - ctx.currentTime) * 1000);
  setTimeout(() => {
    playing = false;
    gateUntil = performance.now() + tailMs;
    send({ type: "playback_done", ...extra });
  }, wait + tailMs);
}
function stopPlayback() {
  // Barge-in: drop queued audio by closing the output timeline.
  playEnd = ctx ? ctx.currentTime : 0;
  playing = false;
}

// ------------------------------------------------------------------ camera
async function cameraEnable(on) {
  if (on && !camStream) {
    try {
      camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment", width: { ideal: 640 }, height: { ideal: 480 } },
      });
      $("video").srcObject = camStream;
      await $("video").play();
    } catch (e) {
      log("sys", "Camera not available: " + (e.message || e.name));
      cameraOn = false;
    }
  } else if (!on && camStream) {
    camStream.getTracks().forEach((t) => t.stop());
    camStream = null;
  }
}
async function capture(cmd) {
  const report = (err) => send({ type: "capture", job_id: cmd.job_id, status: "error", err });
  if (!camStream) return report("phone camera is off");
  try {
    const v = $("video"), c = $("canvas");
    const w = 640, h = Math.round(640 * (v.videoHeight || 480) / (v.videoWidth || 640));
    c.width = w; c.height = h;
    c.getContext("2d").drawImage(v, 0, 0, w, h);
    const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.8));
    const r = await fetch(cmd.upload_url, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: blob });
    if (!r.ok) return report("upload rejected: HTTP " + r.status);
    log("sys", "📷 photo sent");
  } catch (e) { report(String(e.message || e)); }
}

// ------------------------------------------------------------------ connection
function send(obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }

function connect() {
  disconnect();
  if (!haveCreds()) { showSetup(true); return; }
  const url = (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/v1/device/ws";
  setConn(false, "connecting…");
  ws = new WebSocket(url, ["mitra.v1", "mitra-id." + store.get("id"), "mitra-secret." + store.get("key")]);
  ws.binaryType = "arraybuffer";
  ws.onopen = () => {
    send({
      type: "hello", version: 1, fw: "web-0.1.0", wake: "ptt", camera: cameraOn,
      greet: true, hands_free: conversation, always_listen: conversation,
      audio: { codec: "pcm16", sample_rate: RATE, channels: 1, frame_ms: 20, playback_buffer_ms: PLAYBACK_BUFFER_MS },
    });
  };
  ws.onmessage = (e) => (typeof e.data === "string" ? onJson(JSON.parse(e.data)) : playPcm(e.data));
  ws.onclose = (e) => {
    setConn(false, "offline");
    setState("offline");
    if (e.code === 4401) { log("sys", "Wrong device ID or secret."); showSetup(true); return; }
    if (e.code === 4403) { log("sys", "This device is disabled on the server."); return; }
    if (!started) return;
    const delay = Math.min(30000, 1000 * 2 ** retry++);
    reconnectTimer = setTimeout(connect, delay);
  };
}
function disconnect() {
  clearTimeout(reconnectTimer);
  if (ws) { ws.onclose = null; try { ws.close(); } catch { /* ignore */ } ws = null; }
}

function onJson(m) {
  switch (m.type) {
    case "hello":
      retry = 0;
      tailMs = (m.config && m.config.playback_tail_ms) || 350;
      setConn(true, "connected");
      setState("idle");
      break;
    case "state":
      setState(m.state);
      break;
    case "wake":
      beep(880, 120);
      gateUntil = performance.now() + 400;
      break;
    case "stt":
      log("you", m.text);
      break;
    case "tts":
      if (m.state === "start") { currentMitraMsg = null; }
      else if (m.state === "sentence") {
        if (!currentMitraMsg) currentMitraMsg = log("mitra", m.text);
        else currentMitraMsg.textContent += " " + m.text;
      } else if (m.state === "stop") whenDrained({});
      break;
    case "cue":
      beep(m.name === "repeat" ? 520 : 400, 180);
      whenDrained({ cue: m.name });
      break;
    case "error":
      log("sys", "Mitra had a problem (" + m.code + ")");
      beep(300, 250);
      whenDrained({ cue: m.cue || "no_brain" });
      break;
    case "capture":
      capture(m);
      break;
    case "camera":
      if (m.active) log("sys", "📷 looking…");
      break;
    case "goodbye":
      log("sys", "Server closed the session: " + m.reason);
      break;
  }
}

// ------------------------------------------------------------------ controls
async function start() {
  try {
    await startAudio();
  } catch (e) {
    log("sys", "Microphone blocked: " + (e.message || e.name) +
      (location.protocol !== "https:" && location.hostname !== "localhost" ? " (the mic needs HTTPS)" : ""));
    return;
  }
  if (cameraOn) await cameraEnable(true);
  started = true;
  try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { /* optional */ }
  refreshToggles();
  connect();
}

const talk = $("talk");
talk.addEventListener("pointerdown", async (e) => {
  e.preventDefault();
  if (!started) { talk.disabled = true; await start(); talk.disabled = false; return; }
  if (ctx.state === "suspended") ctx.resume();
  if (state === "responding" || playing) { stopPlayback(); send({ type: "abort" }); }
  if (conversation) return;                 // in conversation mode the button only interrupts
  pttHeld = true;
  talk.classList.add("held");
  send({ type: "listen", state: "start", mode: "ptt" });
});
const release = () => {
  if (!pttHeld) return;
  pttHeld = false;
  talk.classList.remove("held");
  send({ type: "listen", state: "stop" });
};
talk.addEventListener("pointerup", release);
talk.addEventListener("pointercancel", release);
talk.addEventListener("pointerleave", release);

$("convBtn").onclick = () => {
  conversation = !conversation;
  store.set("conv", conversation ? "1" : "0");
  refreshToggles();
  if (started) connect();                   // hands-free is agreed in the hello: reconnect
};
$("camBtn").onclick = async () => {
  cameraOn = !cameraOn;
  store.set("cam", cameraOn ? "1" : "0");
  if (started) await cameraEnable(cameraOn);
  refreshToggles();
  if (started) connect();                   // camera availability is announced in the hello
};
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState === "visible" && started) {
    if (ctx && ctx.state === "suspended") ctx.resume();
    try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { /* optional */ }
    if (!ws || ws.readyState > 1) connect();
  }
});

// ------------------------------------------------------------------ boot
readLink();
showSetup(!haveCreds());
refreshToggles();
setState("offline");
talk.disabled = false;
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
