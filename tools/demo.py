"""A second copy of the app on made-up data, for demos and evals: http://127.0.0.1:8710.

  .venv\\Scripts\\python tools\\demo.py          build the data and start it (about a minute)
  .venv\\Scripts\\python tools\\demo.py --stop   stop it
  python tools/demo.py --fill                 only add tax papers and documents to a running copy (compose.yaml uses this)

Needs the normal stack running (start.ps1). Its data lives in data/synthetic and "today" is 31 March 2026; your own data
and the app on :8700 are never touched.
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
APP, WORKER_PORT = "http://127.0.0.1:8710", 8721
DATA = ROOT / "data" / "synthetic"
TAX_FILES = ROOT / "evals" / "synthetic" / "out" / "seed7" / "tax"
ENV = {**os.environ, "PFA_TODAY": "2026-03-31", "PFA_DATA_DIR": str(DATA), "PFA_PORT": "8710", "PFA_WORKER_PORT": str(WORKER_PORT),
       "PFA_RAG_DIR": str(DATA / "rag")}


def stop() -> None:
    for port in (8710, WORKER_PORT):
        for line in subprocess.run(["netstat", "-ano"], capture_output=True, text=True).stdout.splitlines():
            if f"127.0.0.1:{port} " in line and "LISTENING" in line:
                subprocess.run(["taskkill", "/PID", line.split()[-1], "/T", "/F"], capture_output=True)


def spawn(name: str, command: list[str]) -> None:
    with (ROOT / "logs" / f"{name}.log").open("w", encoding="utf-8") as log:
        subprocess.Popen(command, cwd=ROOT, env=ENV, stdout=log, stderr=log, creationflags=subprocess.CREATE_NO_WINDOW)


def wait_for(url: str, seconds: int = 60) -> None:
    for _ in range(seconds):
        try:
            httpx.get(url, timeout=2)
            return
        except httpx.HTTPError:
            time.sleep(1)
    raise SystemExit(f"{url} did not start: see logs/")


def add_tax_papers(app: httpx.Client) -> None:
    for year in ("2024-25", "2025-26", "2026-27"):
        app.post(f"/api/tax/rules/{year}/approve").raise_for_status()
    for name, kind in (("cas.pdf", "cas"), ("broker_pnl.xlsx", "broker_pnl"), ("form16.pdf", "form16")):
        app.post("/api/investments/import", data={"kind": kind}, files={"file": (name, (TAX_FILES / name).read_bytes())}).raise_for_status()


def add_documents(app: httpx.Client, folder: Path) -> None:
    """The made-up policies and tax pages, and one expired policy that answers must leave out."""
    from evals.rag.corpus import build

    documents = [(folder / d.file, {"collection": d.collection, "doc_type": d.doc_type, "tax_year": d.tax_year or "", "title": d.title})
                 for d in build(folder)]
    documents.append((ROOT / "evals" / "chat" / "fixtures" / "old_bike_policy.md", {
        "collection": "personal", "doc_type": "policy", "title": "Coral Two-Wheeler Insurance Policy",
        "valid_from": "2024-04-01", "valid_until": "2025-03-31"}))
    for path, fields in documents:
        app.post("/api/documents", data=fields, files={"file": (path.name, path.read_bytes())}).raise_for_status()
    statuses, busy = set(), True
    while busy:
        time.sleep(2)
        statuses = {d["status"] for d in app.get("/api/documents").json()["rows"]}
        busy = bool(statuses & {"queued", "ingesting"})
    print("documents:", ", ".join(sorted(statuses)))


def fill() -> None:
    """Everything the statements don't hold. Does nothing when it was done before."""
    with httpx.Client(base_url=APP, timeout=180) as app, tempfile.TemporaryDirectory() as folder:
        if not app.get("/api/documents").json()["rows"]:
            add_tax_papers(app)
            add_documents(app, Path(folder))
        print("tax still to pay:", app.get("/api/tax/check", params={"year": "2025-26"}).json()["payable"], "(should be 12570)")
    print(f"ready: {APP}")


def start() -> None:
    stop()
    shutil.rmtree(DATA / "rag", ignore_errors=True)
    # statements and tax papers, as files
    subprocess.run([sys.executable, "-X", "utf8", "-m", "evals.synthetic.tax_year"], cwd=ROOT, check=True)
    subprocess.run(["node", "scripts/seed-synthetic.js"], cwd=ROOT / "server", check=True)
    spawn("eval-worker", [sys.executable, "-m", "uvicorn", "ai.worker:app", "--host", "127.0.0.1", "--port", str(WORKER_PORT)])
    spawn("eval-server", ["node", "server/src/main.js"])
    wait_for(f"http://127.0.0.1:{WORKER_PORT}/health")
    wait_for(f"{APP}/health")
    fill()


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--stop", action="store_true")
    ap.add_argument("--fill", action="store_true")
    args = ap.parse_args()
    (stop if args.stop else fill if args.fill else start)()
