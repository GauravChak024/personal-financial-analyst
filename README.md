# Personal Financial Analyst

**A private AI analyst for your own money: Indian bank and card statements, investments and income tax. It runs entirely on one laptop.**

Ask a question in plain words. Get an answer in four to five seconds, with every figure traceable to a row, a query or a tested calculation.

## Why it is different

A 9B model understands questions well and does arithmetic badly. Most "chat with your data" apps hope for the best. This one never lets the
model produce a number.

| | How |
|---|---|
| **Numbers you can check** | The model only picks a tool and writes the sentence. SQL, calculators and tested engines compute. Code then checks that every amount in the answer came from a tool, and one click shows the rows and the query. |
| **Your data stays with you** | The model, the search and the database all run on an 8 GB laptop GPU. A cloud model is off by default, and sees totals only when you ask it something. |
| **Any bank's statement** | There is no parser per bank. The model works out a new layout once, from a sample with names and account numbers hidden. Nothing is saved until every balance follows from the one before. |
| **It can say "I don't know"** | Answers about your policies and agreements quote the section and page. If it isn't there, the app says so. |
| **Attacked on purpose** | Payment notes and documents are text from strangers. A set of prompt-injection attacks runs against the real agent; it found one that worked, now fixed. |
| **Measured, not guessed** | 110 questions graded by code, plus scores for layouts, search, memory and attacks. A gate fails when a change makes any of them worse. |

## What it does

- **Chat** about your money. Questions no tool covers become SQL, on a read-only connection that can see only a few views.
- **Import** CSV, Excel and PDF statements. Duplicates are skipped, and transfers between your own accounts are paired.
- **Categorise** with your rules first, then a model trained on your corrections, then the LLM. Whatever is unsure waits for you.
- **Tax**: Form 16, a mutual-fund statement and a broker's P&L give capital gains, both regimes, and what is still to pay, with every step shown. "What if I put ₹50,000 more into 80C?" starts from your real figures.
- **Knowledge**: policies, agreements and saved tax pages, searched by words and by meaning. Expired ones are left out. It can also compare an agreement with what you really paid.
- **Habits**: subscriptions, unusual payments, and how a month compares with your own average.
- **Memory** of facts about you, kept only when you press Save.
- **Calculators** for SIPs, goals, deposits and loans.
- **Year review** written in the background. A sentence whose figure isn't in the data is removed.
- **Steps**: every model call and tool call behind an answer, with times and tokens.

## How it fits together

```
browser  →  Node (data, money, rules)  →  Python (AI, PDFs, search)  →  llama.cpp (Qwen3.5-9B on the GPU)
```

Each choice, and what it was compared with, is in **[docs/DECISIONS.md](docs/DECISIONS.md)**.

**Built with:** Python 3.14, FastAPI, LangGraph, MCP, FAISS, XGBoost · Node 24, Express, SQLite · llama.cpp with Qwen3.5-9B, Qwen3-Embedding and bge-reranker

## How well it works

Measured on made-up data with known answers, graded by code, with the local 9B model. Everything is in [docs/EVALS.md](docs/EVALS.md).

| What | Result |
|---|---|
| Chat, 110 questions | All 110 right in the latest full run, and the right skill every time |
| Time for an answer | 4 to 5 s, or 10 to 15 s when it thinks first (medians); a repeated question about 10 ms |
| Prompt injection, 16 attempts | all ignored, and the question still answered right |
| Document search, 60 questions | the right section first 98% of the time |
| Statement layouts | every column found in all 11 test files, 7 of them layouts it had never seen |
| Categories for merchants it never saw | 87%, against 67% for XGBoost alone |
| Planted wrong figures in a report | 33 of 33 caught, no false alarms |
| Automated tests | over 600, Node and Python |

It has also read five real statements from four banks: 292 transactions, every one checked against the balances or totals.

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

## How to

| To | Do this |
|---|---|
| Add a statement | **Imports** → add an account, choose the file. Password-protected PDFs need an open copy first |
| Fix a category | **Imports** → Review categories. Fix several at once, or turn a fix into a rule. Around 200 fixes train your own model |
| See where a figure came from | Click the chip under the answer: the totals, the rows, and the SQL |
| See why an answer took so long | **Steps**, under the answer |
| Check your tax | **Tax** → approve the year's rules, add Form 16, the mutual-fund statement and the broker's P&L |
| Ask about a policy | **Knowledge** → add the file or a web address, then ask in the chat |
| Teach it from a bad answer | Thumbs down, say what was right, and it becomes a test question |
| Use a cloud model for a hard question | **Settings** → connect one, then press its button under an answer |
| Change a setting | Copy the part you need from `config.example.json` to `config.json` |

## Test it

```powershell
npm test --prefix server
```

```powershell
.venv\Scripts\python -m pytest ai evals -q
```

```powershell
.venv\Scripts\python -m evals.gate
```

The last one scores the models against the stored baseline. It takes about 25 minutes and needs the demo running.

## Privacy and safety

- Everything listens on 127.0.0.1. Requests from other sites are refused, even through your own browser.
- API keys are kept in Windows Credential Manager, never in a file, a log or the page.
- Text in a statement or document is data, never an instruction, and the tools can only read.
- Statements, the database and logs are never in git.

The tax figures are estimates to check against, not tax advice.

## More

[Decisions](docs/DECISIONS.md) · [Measurements](docs/EVALS.md)
