# Personal Financial Analyst

**A private AI analyst for your own money: Indian bank and card statements, investments and income tax. It runs entirely on one laptop.**

Ask a question in plain words. Get an answer in four to five seconds, with every figure traceable to a row, a query or a tested calculation.

[![Watch the demo](docs/images/demo-poster.png)](docs/demo.mp4)

*[Watch the demo](docs/demo.mp4) (47 seconds, no sound, made-up data).*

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

| Dashboard | Tax |
|---|---|
| ![Dashboard](docs/images/dashboard.png) | ![Tax](docs/images/tax.png) |
| **An answer, and the query behind it** | **How an answer was made** |
| ![Chat with evidence](docs/images/chat-evidence.png) | ![Steps](docs/images/chat-steps.png) |

## How it fits together

![High-level design](docs/images/architecture.svg)

The agent is a LangGraph loop: pick a skill, call tools over MCP, check every figure, answer. Diagrams of each flow are in
**[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

Each choice, and what it was compared with, is in **[docs/DECISIONS.md](docs/DECISIONS.md)**.

**Built with:** Python 3.14, FastAPI, LangGraph, MCP, FAISS, XGBoost · Node 24, Express, SQLite · llama.cpp with Qwen3.5-9B, Qwen3-Embedding and bge-reranker · Docker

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

| You need | |
|---|---|
| Graphics card | NVIDIA with 8 GB, and a CUDA 13 driver. Close games and other GPU-heavy programs first |
| Memory | the app uses 7 to 10 GB. Tested on a laptop with 32 GB; Docker Desktop normally gets half of the total |
| Disk | about 20 GB |
| For Docker | Docker with GPU support. On Windows, Docker Desktop with WSL 2 |
| For Windows without Docker | Node 24, Python 3.14, and llama.cpp in `runtime/llama.cpp/` ([models/README.md](models/README.md)) |

First, once, download the models (7 GB, checksums verified, a broken download carries on where it stopped). Any Python 3 will do:

```powershell
python tools/models.py download llm embed rerank
```

Then choose **one** of the two ways below. Don't run both at once: they share the graphics card and the ports.

| | Docker | Windows |
|---|---|---|
| Made-up data, to try it | `docker compose --profile demo up -d --build` | `.\demo.ps1` |
| Your own data | `docker compose up -d --build` | `.\start.ps1` |
| What is running? | `docker compose --profile demo ps` | `.\start.ps1 -Status` |
| Stop everything | `docker compose --profile demo down` | `.\stop.ps1` |

The demo opens at **http://127.0.0.1:8710**, your own app at **http://127.0.0.1:8700**. The demo starts both. The first Docker build downloads
about 2.8 GB; after that, starting takes about 45 seconds.

Windows needs this once, before the first start:

```powershell
python -m venv .venv
```

```powershell
.venv\Scripts\python -m pip install -r ai\requirements.txt -c ai\requirements.lock
```

```powershell
npm ci --prefix server
```

### What gets started

| Part | Docker container | Port | Uses |
|---|---|---|---|
| Language model, Qwen3.5-9B | `llm` | 8090 | about 6.7 GB of graphics memory |
| Embeddings | `embed` | 8091 | processor, 1 to 1.6 GB of memory |
| Reranker | `rerank` | 8092 | processor, up to 0.7 GB |
| Python worker: agent, files, search | `worker` | 8701 | about 0.2 GB |
| Node server: data, figures, pages | `server` | 8700 | under 0.1 GB |
| The demo's own worker and server | `demo-worker`, `demo-server` | 8721, 8710 | about 0.3 GB |

Docker also runs `net`, which only holds the shared network, and `demo-seed` and `demo-fill`, which build the demo's data and then exit: "Exited (0)"
is right for those two. From outside Docker, only 8700 and 8710 can be reached.

### Stop it properly

- **Docker:** always use `docker compose --profile demo down`, also when you only used your own data. Without `--profile demo`, the demo's containers keep
  running. Your data stays in a Docker volume. **Adding `-v` deletes it.**
- **Windows:** `.\stop.ps1` stops the app, the demo and the models, and frees the graphics card. Your data stays in `data\`.
- Closing the browser tab stops nothing.

### Everyday commands

| To | Docker | Windows |
|---|---|---|
| See what a part is doing | `docker compose logs -f server` (or `worker`, `llm`) | `Get-Content logs\ai-worker.log -Tail 20 -Wait` |
| See memory use | `docker stats` | `.\start.ps1 -Status` |
| Get a new version running | `git pull`, then `docker compose up -d --build` | `.\stop.ps1`, `git pull`, `npm ci --prefix server`, `.\start.ps1` |
| Start the demo afresh | stop, then `docker volume rm pfa_demo-data`, then start it | `.\demo.ps1` always does |
| Remove it from Docker, data kept | `docker compose --profile demo down --rmi all` | |

**Back up your data.** Stop the app first. On Windows, copy the `data` folder. In Docker:

```powershell
docker run --rm -v pfa_data:/data:ro -v "${HOME}\pfa-backup:/backup" node:24-slim tar czf /backup/pfa-data.tgz -C /data .
```

The backup holds all your transactions and isn't encrypted, so keep it somewhere safe. To restore it, with the app stopped, run these three in order.
**The first one deletes the data that is in Docker now:**

```powershell
docker volume rm pfa_data
```

```powershell
docker compose create server
```

```powershell
docker run --rm -v pfa_data:/data -v "${HOME}\pfa-backup:/backup:ro" node:24-slim tar xzf /backup/pfa-data.tgz -C /data
```

### Deploy it on another machine

Copy or clone the repository, download the models, and start it with Docker as above. Nothing else is needed. It has been tested on Windows 11 with Docker
Desktop. Linux should work with the same file and the NVIDIA Container Toolkit, but that hasn't been tried.

The app answers only on the machine it runs on. To use it from your laptop, open an SSH tunnel and then http://127.0.0.1:8700. The port must be the same on
both sides, or the app refuses the request:

```powershell
ssh -L 8700:127.0.0.1:8700 you@that-machine
```

**Don't put it on the public internet.** It is built for one person and has no sign-in. Many users would need real accounts, Postgres, a server like vLLM for the
model, and a secrets manager ([what could come next](docs/ROADMAP.md)).

### If something goes wrong

| What you see | Why, and what to do |
|---|---|
| `port is already allocated`, or a port in use | The other copy is running. Stop it: `.\stop.ps1`, or `docker compose --profile demo down` |
| "can't reach the model: is it running?" | The model server stopped or is still loading. Look at `docker compose logs llm` or `logs\llama-llm.log` |
| Answers suddenly take much longer | The graphics memory is full (above about 7.6 GB in all). Close other programs that use it |
| `host not allowed` | Open the app as `127.0.0.1` or `localhost`, with its own port |
| A cloud model stopped working after a Docker restart | Docker keeps API keys in memory only. Type the key again in Settings |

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
| Add a tool, a skill, a page or a tax year | [Where to add something](docs/ARCHITECTURE.md#11-folders-and-where-to-add-something) |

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
- API keys are kept in Windows Credential Manager, or only in memory in Docker. They are never in a file, a log or the page.
- Text in a statement or document is data, never an instruction, and the tools can only read.
- Statements, the database and logs are never in git or in a Docker image.

The tax figures are estimates to check against, not tax advice.

## More

[Decisions](docs/DECISIONS.md) · [Measurements](docs/EVALS.md)
· [Architecture](docs/ARCHITECTURE.md) · [What could come next](docs/ROADMAP.md)
