"""Measures memory use and speed of the model server with different flags, with prompts that really fill the context.

  python -m evals.tune --profile llm --variant "" --variant "-c 131072 -ctk q4_0 -ctv q4_0"

Refuses to run while a model server is up.
"""

from __future__ import annotations

import argparse
import json
import os
import shlex
import subprocess
import time
from datetime import datetime
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
FILLER = (
    "Statement line {i}: UPI/DR/50000{i:07d}/SWIGGY/YESB/swiggy@ybl/Payment debit 412.00 balance 18,450.00. "
)


def load_cfg() -> dict:
    cfg = json.loads((ROOT / "config.example.json").read_text(encoding="utf-8"))
    over = ROOT / "config.json"
    if over.exists():
        o = json.loads(over.read_text(encoding="utf-8"))
        cfg["servers"].update(o.pop("servers", {}))
        cfg.update(o)
    return cfg


def vram_mib() -> int:
    out = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
                         capture_output=True, text=True, check=True).stdout
    return int(out.split()[0])


def merge_args(base: list[str], variant: list[str]) -> list[str]:
    """Variant flags replace the same flag in the base list (flags here all take exactly one value)."""
    out = list(base)
    i = 0
    while i < len(variant):
        flag, val = variant[i], variant[i + 1]
        if flag in out:
            out[out.index(flag) + 1] = val
        else:
            out += [flag, val]
        i += 2
    return out


def tokenize(client: httpx.Client, url: str, text: str) -> int:
    return len(client.post(f"{url}/tokenize", json={"content": text}).json()["tokens"])


def prompt_of(client: httpx.Client, url: str, depth: int) -> str:
    # ~38 tokens per line; build then trim by measuring.
    n = max(1, depth // 38)
    text = "".join(FILLER.format(i=i) for i in range(n))
    while tokenize(client, url, text) > depth and n > 1:
        n = int(n * 0.95)
        text = "".join(FILLER.format(i=i) for i in range(n))
    return text + "\nQuestion: how many Swiggy lines are above? Answer with one number."


def measure(client: httpx.Client, url: str, depth: int, gen_tokens: int) -> dict:
    body = {
        "messages": [{"role": "user", "content": prompt_of(client, url, depth)}],
        "max_tokens": gen_tokens, "temperature": 0, "cache_prompt": False,
        "chat_template_kwargs": {"enable_thinking": False},
        # Force generation length so decode speed is measured on a full run of tokens.
        "ignore_eos": True,
    }
    t0 = time.time()
    r = client.post(f"{url}/v1/chat/completions", json=body, timeout=1800).json()
    wall = time.time() - t0
    t = r.get("timings", {})
    return {
        "depth": depth, "prompt_tokens": t.get("prompt_n"), "prefill_tps": round(t.get("prompt_per_second", 0), 1),
        "gen_tokens": t.get("predicted_n"), "gen_tps": round(t.get("predicted_per_second", 0), 1),
        "wall_s": round(wall, 1), "vram_mib_during": vram_mib(),
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--profile", default="llm")
    ap.add_argument("--variant", action="append", default=None, help='extra flags, e.g. "-c 65536"; "" = profile as is')
    ap.add_argument("--depths", default="1000,16000,28000")
    ap.add_argument("--gen", type=int, default=128)
    args = ap.parse_args()

    cfg = load_cfg()
    prof = cfg["servers"][args.profile]
    host, port = cfg["llamaServer"]["host"], prof["port"]
    url = f"http://{host}:{port}"
    spill = cfg["llamaServer"]["vramSpillMiB"]
    try:
        httpx.get(f"{url}/health", timeout=1)
        raise SystemExit(f"Something is already listening on {url}; stop it first (stop.ps1).")
    except httpx.TransportError:
        pass

    idle = vram_mib()
    results = []
    for v in args.variant or [""]:
        vflags = shlex.split(v)
        srv_args = merge_args(prof["args"], vflags)
        ctx = int(srv_args[srv_args.index("-c") + 1])
        cmd = [str(ROOT / cfg["llamaServer"]["binary"]), "-m", str(ROOT / prof["model"]), *srv_args,
               "--host", host, "--port", str(port)]
        log = (ROOT / "logs" / "tune-server.log").open("w")
        proc = subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT, env=os.environ.copy())
        row = {"profile": args.profile, "variant": v or "(profile)", "ctx": ctx, "idle_vram_mib": idle}
        try:
            with httpx.Client(timeout=30) as client:
                t0 = time.time()
                while True:
                    if proc.poll() is not None:
                        raise RuntimeError(f"server exited ({proc.returncode}); see logs/tune-server.log")
                    try:
                        if client.get(f"{url}/health").status_code == 200:
                            break
                    except httpx.TransportError:
                        pass
                    if time.time() - t0 > 600:
                        raise RuntimeError("not healthy after 10 min")
                    time.sleep(1)
                row["load_s"] = round(time.time() - t0, 1)
                row["vram_mib_loaded"] = vram_mib()
                row["runs"] = []
                for d in (int(x) for x in args.depths.split(",")):
                    if d > ctx - args.gen - 64:
                        continue
                    m = measure(client, url, d, args.gen)
                    row["runs"].append(m)
                    print(f"  {row['variant']:<34} depth {d:>6}: prefill {m['prefill_tps']:>7} tok/s  "
                          f"gen {m['gen_tps']:>5} tok/s  VRAM {m['vram_mib_during']} MiB", flush=True)
                peak = max([row["vram_mib_loaded"]] + [r["vram_mib_during"] for r in row["runs"]])
                row["peak_vram_mib"] = peak
                row["spill_risk"] = peak > spill
        except Exception as e:  # keep going with the next variant
            row["error"] = str(e)
            print(f"  {row['variant']}: ERROR {e}")
        finally:
            subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True)
            proc.wait()
            log.close()
            time.sleep(3)
        print(f"{row['variant']}: loaded {row.get('vram_mib_loaded')} MiB, peak {row.get('peak_vram_mib')} MiB "
              f"(idle {idle}, spill limit {spill}){'  <-- SPILL RISK' if row.get('spill_risk') else ''}", flush=True)
        results.append(row)

    out = ROOT / "evals" / "results"
    out.mkdir(parents=True, exist_ok=True)
    f = out / f"tune_{args.profile}_{datetime.now():%Y%m%d_%H%M%S}.json"
    f.write_text(json.dumps(results, indent=2), encoding="utf-8")
    print(f"-> {f}")


if __name__ == "__main__":
    main()
