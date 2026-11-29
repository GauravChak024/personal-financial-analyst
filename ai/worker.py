"""The Python worker's HTTP routes. Each one calls the function that does the work; nothing else happens here.

Node is the only caller (server/src/worker/client.js lists the same routes). Request bodies can hold an API key, so
they are never logged and never echoed in an error.

Run: .venv\\Scripts\\python -m uvicorn ai.worker:app --host 127.0.0.1 --port 8701
"""

from __future__ import annotations

import json

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from ai.agent.schemas import ChatRequest
from ai.agent.service import run_chat
from ai.categorize import cascade, training
from ai.categorize.schemas import CategorizeRequest, TrainRequest
from ai.errors import WorkerError
from ai.extract.extractor import extract_file
from ai.layout.infer import infer_layout
from ai.llm import LLMConfig

app = FastAPI(title="Personal Financial Analyst AI worker", docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def _only_node(request: Request, call_next):
    """A web page could point its own name at this port, and the routes read files by path. Node sends no Origin."""
    if request.url.hostname not in ("127.0.0.1", "localhost") or "origin" in request.headers:
        return JSONResponse({"error": "not allowed", "code": "forbidden"}, status_code=403)
    return await call_next(request)


@app.exception_handler(WorkerError)
async def _worker_error(_: Request, e: WorkerError) -> JSONResponse:
    return JSONResponse({"error": e.message, "code": e.code}, status_code=e.status)


@app.exception_handler(RequestValidationError)
async def _bad_request(_: Request, e: RequestValidationError) -> JSONResponse:
    where = sorted({".".join(str(p) for p in err["loc"]) for err in e.errors()})  # names only: values may hold a key
    return JSONResponse({"error": f"invalid request: {', '.join(where)}", "code": "bad_request"}, status_code=400)


@app.exception_handler(Exception)
async def _internal(_: Request, e: Exception) -> JSONResponse:
    return JSONResponse({"error": f"internal error ({type(e).__name__})", "code": "internal"}, status_code=500)


class FileRequest(BaseModel):
    path: str


class InferLayoutRequest(BaseModel):
    rows: list[list[str | None]]
    header_guess: int = Field(ge=0)
    llm: LLMConfig
    rejected: dict | None = None  # a layout that read this file wrongly


@app.get("/health")
def health() -> dict:
    return {"status": "ok"}


# ── statements ───────────────────────────────────────────────────────────────
@app.post("/extract")
def _extract(req: FileRequest) -> dict:
    return extract_file(req.path)


@app.post("/infer-layout")
def _infer_layout(req: InferLayoutRequest) -> dict:
    return infer_layout(req.rows, req.header_guess, req.llm, req.rejected)


@app.post("/categorize")
def _categorize(req: CategorizeRequest) -> dict:
    return cascade.categorize(req)


@app.post("/train")
def _train(req: TrainRequest) -> dict:
    return training.train(req)


# ── chat ─────────────────────────────────────────────────────────────────────
@app.post("/chat")
async def _chat(req: ChatRequest) -> StreamingResponse:
    async def lines():  # one JSON event per line; if Node disconnects, the run is cancelled
        async for event in run_chat(req):
            yield json.dumps(event, ensure_ascii=False) + "\n"

    return StreamingResponse(lines(), media_type="application/x-ndjson")
