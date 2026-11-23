# Personal Financial Analyst

**A private AI analyst for your own money: Indian bank and card statements, investments and income tax. It runs entirely on one laptop.**

Work in progress. The aim: ask a question in plain words and get an answer whose every figure can be traced to your own statements, without any of it leaving the machine.

## What it does

- Runs a local model and shows, in **Settings**, which model does which job. Cloud models can be connected; keys go to Windows Credential Manager.

## How it fits together

```
browser  →  Node (data, money, rules)  →  Python (AI, PDFs, search)  →  llama.cpp (Qwen3.5-9B on the GPU)
```

Each choice, and what it was compared with, is in **[docs/DECISIONS.md](docs/DECISIONS.md)**.

## Run it

You need Windows, an NVIDIA graphics card with 8 GB, Node 24, Python 3.14, and llama.cpp in `runtime/llama.cpp/` ([models/README.md](models/README.md)). Once:

```powershell
python tools/models.py download
```

```powershell
python -m venv .venv
```

```powershell
.venv\Scripts\python -m pip install -r ai\requirements.txt -c ai\requirements.lock
```

```powershell
npm ci --prefix server
```

Then `.\start.ps1`, open http://127.0.0.1:8700, and `.\stop.ps1` to stop.

## Test it

```powershell
npm test --prefix server
```

```powershell
.venv\Scripts\python -m pytest ai evals -q
```

## Privacy and safety

- Everything listens on 127.0.0.1. Requests from other sites are refused, even through your own browser.
- API keys are kept in Windows Credential Manager, never in a file, a log or the page.
- Statements, the database and logs are never in git.

## More

[Decisions](docs/DECISIONS.md) · [Measurements](docs/EVALS.md)
