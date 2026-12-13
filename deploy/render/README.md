# Mitra on Render (free plan)

One Docker web service (`render.yaml` at the repo root) runs the backend and Mosquitto together.
Render's free plan has 512 MB RAM, 0.1 CPU, one public port and no disk, so the heavy local models
are swapped for free APIs:

| Job | Provider |
|---|---|
| Answers, camera descriptions | Gemini (`GEMINI_API_KEY`) |
| Speech-to-text | Gemini (`MITRA_STT_PROVIDER=chat_audio`), same key |
| Voice | Microsoft Edge neural voices (`MITRA_TTS_PROVIDERS=edge`), free, no key |
| Wake word | openWakeWord "Hey Jarvis" on the CPU (no API calls while idle) |
| Camera broker | Mosquitto in the container, reached at `wss://<app>.onrender.com/mqtt` via the backend |
| Device registry | `MITRA_DEVICES_JSON` env var (ids + secret hashes), re-seeded on every boot |

## Deploy
1. Push the repo to GitHub. Render: **New → Blueprint →** pick the repo. It reads `render.yaml`.
2. Paste the two secret values when asked:
   - `GEMINI_API_KEY`: your Gemini API key.
   - `MITRA_DEVICES_JSON`: the device registry (generate locally, see below).
3. Wait for the first build (~5 min). Check `https://<app>.onrender.com/healthz`.

## Devices
The registry lives in an env var, so add devices locally and paste the result into Render:
`python tools/render_devices.py add phone-001` prints the new secret (once) and the updated
`MITRA_DEVICES_JSON`. Flash board credentials with `tools/render_devices.py nvs <id> <url> ...`.
Changing `MITRA_DEVICES_JSON` in the dashboard restarts the service.

## Free-plan limits
* The service **sleeps after 15 minutes without incoming requests** and takes ~1 minute to wake.
  Keep it awake with a free uptime pinger (e.g. cron-job.org or UptimeRobot) calling
  `https://<app>.onrender.com/healthz` every 10 minutes. 750 free hours/month cover one service 24/7.
* Restarts and deploys drop the robot's connection for a minute; it reconnects by itself.
* Edge voices and Gemini's free tier are third-party services with their own limits.
