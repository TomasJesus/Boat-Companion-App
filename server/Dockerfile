# Online demo of the Boat companion app: the simulated boat only (server/README.md).
# Build context is the repository root:  docker build -f server/Dockerfile -t boat-demo .

# 1. Frontend (TypeScript + Vite) -> static files
FROM node:26-slim AS frontend
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# 2. Backend (FastAPI). Only the web-server pins from requirements.txt: no Bluetooth,
#    tests or PyInstaller on a server.
FROM python:3.13-slim
WORKDIR /app/backend
COPY backend/requirements.txt /tmp/requirements.txt
RUN grep -E '^(fastapi|uvicorn\[standard\]|python-multipart|platformdirs)==' /tmp/requirements.txt \
        > /tmp/server-requirements.txt \
    && pip install --no-cache-dir -r /tmp/server-requirements.txt
COPY backend/ ./
COPY --from=frontend /src/frontend/dist /app/frontend/dist

# Not root; data (routes, runs, logs) in /data, wiped on every restart.
RUN useradd --create-home demo && mkdir -p /data && chown demo /data
USER demo
ENV PORT=10000 PYTHONUNBUFFERED=1
EXPOSE 10000
CMD ["python", "-m", "app", "--demo", "--data-dir", "/data"]
