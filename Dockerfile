# Two images from the same source: the Python worker and the Node server. Used by compose.yaml.

# ── Python worker ───────────────────────────────────────────────────────
FROM python:3.14-slim AS worker
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PYTHONUTF8=1
COPY ai/requirements.txt ai/requirements.lock /tmp/
# requirements.txt says what, the lock says which version. xgboost-cpu is the same library without 340 MB of GPU parts.
RUN sed -i 's/^xgboost/xgboost-cpu/' /tmp/requirements.txt /tmp/requirements.lock \
 && pip install --no-cache-dir -r /tmp/requirements.txt -c /tmp/requirements.lock
COPY . .
RUN mv docker/config.json config.json \
 && python -m evals.synthetic.tax_year \
 && useradd --uid 1000 app && mkdir -p data/synthetic && chown -R app data
USER app
CMD ["python", "-m", "uvicorn", "ai.worker:app", "--host", "127.0.0.1", "--port", "8701"]

# ── Node server ─────────────────────────────────────────────────────────
FROM node:24-slim AS server
WORKDIR /app
ENV NODE_ENV=production
COPY server/package.json server/package-lock.json server/
RUN npm ci --prefix server --omit=dev
COPY . .
COPY --from=worker /app/evals/synthetic/out evals/synthetic/out
RUN mv docker/config.json config.json && mkdir -p data/synthetic && chown -R node data
USER node
CMD ["node", "server/src/main.js"]
