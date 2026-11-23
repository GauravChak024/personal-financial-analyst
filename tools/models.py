"""Downloads the model files in models/manifest.json, resumes broken downloads and checks their SHA-256.

  python tools/models.py list | download [role ...] | verify [role ...]

Roles: llm, llm_small, embed, rerank. Standard library only, so it runs before anything is installed.
"""

from __future__ import annotations

import hashlib
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "models"
MANIFEST = json.loads((MODELS / "manifest.json").read_text(encoding="utf-8"))["models"]
CHUNK = 8 * 1024 * 1024


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while block := f.read(CHUNK):
            h.update(block)
    return h.hexdigest()


def gb(n: int) -> str:
    return f"{n / 1e9:.2f} GB"


def download(role: str, entry: dict) -> bool:
    target = MODELS / entry["file"]
    if target.exists() and target.stat().st_size == entry["size"]:
        print(f"[{role}] already present: {entry['file']}")
        return True
    part = target.with_suffix(target.suffix + ".part")
    for attempt in range(1, 21):
        have = part.stat().st_size if part.exists() else 0
        if have >= entry["size"]:
            break
        req = urllib.request.Request(entry["url"], headers={"User-Agent": "pfa-model-fetch/0.1"})
        if have:
            req.add_header("Range", f"bytes={have}-")
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                if have and resp.status != 206:  # server ignored Range: start over
                    have = 0
                    part.unlink(missing_ok=True)
                mode = "ab" if have else "wb"
                done, t0, last = have, time.time(), 0.0
                with part.open(mode) as out:
                    while block := resp.read(CHUNK):
                        out.write(block)
                        done += len(block)
                        now = time.time()
                        if now - last > 5:
                            rate = (done - have) / max(now - t0, 1e-6) / 1e6
                            print(f"[{role}] {gb(done)} / {gb(entry['size'])}  {rate:.1f} MB/s", flush=True)
                            last = now
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            print(f"[{role}] attempt {attempt} interrupted ({e}); resuming in 5 s", flush=True)
            time.sleep(5)
    if not part.exists() or part.stat().st_size != entry["size"]:
        print(f"[{role}] FAILED: size mismatch after retries")
        return False
    print(f"[{role}] verifying SHA-256 ...", flush=True)
    if sha256(part) != entry["sha256"]:
        print(f"[{role}] FAILED: SHA-256 mismatch; removing {part.name}")
        part.unlink()
        return False
    part.rename(target)
    print(f"[{role}] OK {entry['file']}")
    return True


def verify(role: str, entry: dict) -> bool:
    target = MODELS / entry["file"]
    if not target.exists():
        print(f"[{role}] missing: {entry['file']}")
        return False
    ok = sha256(target) == entry["sha256"]
    print(f"[{role}] {'OK' if ok else 'SHA-256 MISMATCH'} {entry['file']}")
    return ok


def main(argv: list[str]) -> int:
    cmd = argv[1] if len(argv) > 1 else "list"
    roles = argv[2:] or list(MANIFEST)
    unknown = [r for r in roles if r not in MANIFEST]
    if unknown:
        print(f"unknown role(s): {unknown}; known: {list(MANIFEST)}")
        return 2
    if cmd == "list":
        for r, e in MANIFEST.items():
            present = (MODELS / e["file"]).exists()
            print(f"{r:10} {gb(e['size']):>9}  {'present' if present else 'missing':8} {e['repo']}/{e['file']}")
        return 0
    fn = {"download": download, "verify": verify}.get(cmd)
    if not fn:
        print(__doc__)
        return 2
    results = [fn(r, MANIFEST[r]) for r in roles]
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
