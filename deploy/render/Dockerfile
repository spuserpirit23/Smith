# Mitra on Render's free plan (512 MB RAM, 0.1 CPU, one public port, no disk).
# One container: backend + Mosquitto. Heavy local models are replaced by free APIs:
# Gemini (answers, camera, speech-to-text), Microsoft Edge voices (speech), openWakeWord on CPU.
# Build context = repository root (see render.yaml).
FROM python:3.12-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends mosquitto \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY backend/pyproject.toml ./
COPY backend/mitra ./mitra
RUN pip install --no-cache-dir ".[edge,wake]" \
    && pip install --no-cache-dir --no-deps openwakeword==0.6.0 \
    && python -c "from openwakeword.utils import download_models; download_models(model_names=['hey_jarvis'])"
COPY backend/config ./config
COPY deploy/render/start.sh deploy/render/mosquitto.conf ./render/
COPY deploy/mosquitto/acl ./render/acl

ENV PYTHONUNBUFFERED=1 MITRA_DATA_DIR=/data
CMD ["sh", "/app/render/start.sh"]
