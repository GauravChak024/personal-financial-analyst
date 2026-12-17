# Architecture

The high-level design, the main flows, and where each part lives in the code. Decisions and their reasons are in
[DECISIONS.md](DECISIONS.md).

1. [High-level design](#1-high-level-design)
2. [A question, from start to finish](#2-a-question-from-start-to-finish)
3. [The agent's loop](#3-the-agents-loop)
4. [Importing a statement](#4-importing-a-statement)
5. [Giving a transaction its category](#5-giving-a-transaction-its-category)
6. [Searching your documents](#6-searching-your-documents)
7. [Tax and the year review](#7-tax-and-the-year-review)
8. [What a cloud model may see](#8-what-a-cloud-model-may-see)
9. [Data model](#9-data-model)
10. [Running it: Windows or Docker](#10-running-it-windows-or-docker)
11. [Folders, and where to add something](#11-folders-and-where-to-add-something)

## 1. High-level design

One rule shapes everything: **the model chooses and explains, code computes.** A 9B model is good at understanding a question and bad at
arithmetic, so no figure in this app comes from a model.

![High-level design](images/architecture.svg)

- **Node owns the data and every number.** It is the only process that opens `app.db`, and all money arithmetic is here, in whole paise.
- **Python owns everything that needs a model, a PDF parser or a vector index.** It holds no accounts or transactions of its own; it asks Node
  through MCP tools. It does keep the search index, the trained categoriser and the agent's saved state.
- **The browser only shows things.** No framework and no build step.

| Part | Choice | Why this one |
|---|---|---|
| Agent | LangGraph | The loop, its budgets and its saved state |
| Tools | MCP | One tool layer for the agent and any other client |
| Model | Qwen3.5-9B, Q4_K_M, 64K context | Best score that fits in 8 GB |
| Serving | llama.cpp | Cached prompts, JSON schemas enforced while writing, 8 GB is enough |
| Search | FTS5 + FAISS + cross-encoder | Measured against vectors only, and both without a reranker |
| Data | SQLite | One user, one file, no server |

## 2. A question, from start to finish

```mermaid
sequenceDiagram
  autonumber
  actor You
  participant Web as Browser
  participant Node as Node server
  participant Agent as Python agent
  participant LLM as Qwen3.5-9B

  You->>Web: "How much did I spend on food last month?"
  Web->>Node: POST /api/chat
  alt same first question, and nothing it depends on has changed
    Node-->>Web: the stored answer, about 10 ms
  else
    Node->>Agent: question, history, saved facts, budget
    Agent->>LLM: which skill is this?
    LLM-->>Agent: spending-questions
    Agent->>LLM: the skill's instructions and its tools
    LLM-->>Agent: spend_summary(category: Food, month: …)
    Agent->>Node: MCP tool call
    Node->>Node: check the arguments, run SQL, store the full result as evidence
    Node-->>Agent: a short version and an evidence id
    Agent->>LLM: write the answer
    LLM-->>Agent: a sentence with figures
    Agent->>Agent: is every figure in a tool result?
    Agent-->>Node: tokens as they come, then the result
    Node-->>Web: the same stream
  end
  Web-->>You: the answer, a chart, and the rows and query behind it
```

| Step | Code |
|---|---|
| Store the question, look for a stored answer | `server/src/chat/service.js`, `answer-cache.js` |
| Pick the skill | `ai/agent/router.py`, `ai/skills/*.md` |
| Check arguments, run the tool, store the evidence | `server/src/mcp/`, `server/src/chat/tools/index.js` |
| Check the figures | `ai/agent/numbers.py` |
| Show how the answer was made: every model and tool call | `server/src/chat/trace.js`, `web/chat/trace.js` |
| Afterwards, in the background: a title, facts worth remembering, a summary of a long chat | `server/src/lib/background.js` |

There is one model and it does one thing at a time, so background work waits while a chat runs (`llm-gate.js`).

## 3. The agent's loop

```mermaid
flowchart LR
  start((start)) --> route["<b>route</b><br/>pick a skill, and<br/>whether to think first"]
  route --> agent["<b>agent</b><br/>the model answers<br/>or asks for a tool"]
  agent -- "asks for a tool" --> tools["<b>tools</b><br/>at most 6 calls<br/>and 60 seconds"]
  tools -- "result" --> agent
  agent -- "has an answer" --> check["<b>check</b><br/>is every figure<br/>in a tool result?"]
  check -- "no: one retry" --> agent
  check -- "yes, or flagged" --> finish["<b>finish</b><br/>save the state"]
```

- **A budget per question**: 6 tool calls and 60 seconds. When it runs out, the model must answer with what it has.
- **There is always an answer.** If the model returns nothing twice, code writes one from the tool results.
- **The check** accepts an amount only if it is in a tool result, in the question, or in a saved fact, or is a sum or difference of a few such amounts. After
  one failed retry the answer is shown with a warning on the figures that could not be traced.
- **State** is saved after each step by LangGraph's SQLite checkpointer, so a conversation survives a restart.

### When the model writes SQL

```mermaid
flowchart LR
  q["run_sql(query)"] --> guard{"Tokenizer:<br/>one SELECT, only<br/>the allowed views?"}
  guard -- no --> err["Error back to the model,<br/>which fixes the query"]
  guard -- yes --> child["Separate process,<br/>read-only connection"]
  child --> auth{"SQLite authorizer:<br/>every table and<br/>function allowed?"}
  auth -- no --> err
  auth -- yes --> run["Run: 3 s, 500 rows at most"]
  run -- "error or timeout" --> err
  run --> ev[("Evidence:<br/>query and rows")]
```

Code: `server/src/chat/sql-guard.js`, `sql-policy.js`, `sql-runner.js`, `sql-child.js`.

## 4. Importing a statement

Every bank lays out its file differently. The model works out a new layout **once**, from a masked sample, and code checks the result.

```mermaid
flowchart TD
  f["CSV, XLS, XLSX or PDF"] --> x["Read into rows"]
  x --> known{"Layout seen<br/>before?"}
  known -- "yes: no model, 0.1 s" --> apply
  known -- no --> mask["Mask names and account<br/>numbers in 30 rows"]
  mask --> infer["Model: which column<br/>means what?"]
  infer --> valid{"Do balances<br/>follow?"}
  valid -- "no: try again once" --> infer
  valid -- yes --> apply["Read every row with the layout"]
  apply --> gate{"Every balance follows from<br/>the one before, or the<br/>statement's totals match?"}
  gate -- no --> wait["Waits for you.<br/>Nothing is saved"]
  gate -- yes --> save[("Saved in one<br/>database transaction")]
  save --> after["Skip duplicates, pair transfers<br/>between your own accounts"]
  after --> cat["Categories, section 5"]
```

Code: `server/src/import/pipeline.js`, `ai/extract/`, `ai/layout/`, `server/src/import/reconcile.js`.

## 5. Giving a transaction its category

Cheap and certain first. Each stage passes on what it isn't sure about.

```mermaid
flowchart LR
  t["New transaction"] --> tr{"Transfer between<br/>own accounts?"}
  tr -- yes --> done[("Category set")]
  tr -- no --> r{"One of<br/>your rules?"}
  r -- yes --> done
  r -- no --> x{"XGBoost: sure, and has<br/>seen this merchant?"}
  x -- yes --> done
  x -- no --> l["Model, shown your most<br/>similar past fixes"]
  l --> c{"Confident, and you have<br/>made 50 fixes?"}
  c -- yes --> done
  c -- no --> q["Review queue"]
  q -- "your fix" --> done
  q -. "fixes retrain XGBoost; a new version is<br/>used only if it beats the old one" .-> x
```

Code: `server/src/categorise/cascade.js`, `ai/categorize/`.

## 6. Searching your documents

```mermaid
flowchart TD
  subgraph add["Adding a document"]
    d["PDF, HTML, Markdown, text<br/>or a web page"] --> s["Split by its own sections;<br/>tables stay whole"]
    s --> h["Put title and section path<br/>in front of every piece"]
    h --> i1[("Words: FTS5")]
    h --> i2[("Meaning: FAISS")]
  end
  subgraph ask["Asking"]
    q["Question"] --> fl["Leave out expired documents<br/>and other tax years"]
    fl --> b["Keyword search, BM25"]
    fl --> v["Vector search"]
    b --> rrf["Merge the two lists,<br/>reciprocal rank fusion"]
    v --> rrf
    rrf --> amb{"Both agree on<br/>a close match?"}
    amb -- yes --> sec
    amb -- no --> re["Cross-encoder<br/>reranks the top 10"]
    re --> th{"Good enough?"}
    th -- yes --> sec["Whole sections to the model,<br/>with section and page to quote"]
    th -- "no: reword it, once" --> fl
    th -- "still no" --> nf["'Your documents<br/>don't cover this'"]
  end
  i1 -.-> b
  i2 -.-> v
```

Code: `ai/rag/ingest.py`, `ai/rag/chunk.py`, `ai/rag/retrieve.py`, `server/src/docs/search.js`. The threshold and the other numbers were
chosen by `python -m evals.rag.run`.

## 7. Tax and the year review

```mermaid
flowchart LR
  subgraph docs["Your papers"]
    f16["Form 16"]
    cas["Mutual fund<br/>statement"]
    pnl["Broker P&L"]
  end
  pack["Rules for the year,<br/>rules/*.json"] --> t{"Its own tests<br/>pass, and you<br/>approved it?"}
  docs --> lots["Match sales to purchases,<br/>first in, first out"]
  lots --> eng
  t -- yes --> eng["Tax engine: slabs, capital gains,<br/>rebate, surcharge, cess.<br/><b>No model</b>"]
  eng --> both["Old and new regime,<br/>every step shown"]
  both --> due["Still to pay, or refund"]
```

- **Tax:** `server/src/tax/rules.js` loads the approved rules, `investments/` turns papers into sales, `tax/service.js` gathers the inputs, `tax/engine/`
  computes. `tax/what-if.js` changes one input of that same check. A missing or unapproved year is an error, never a guess.
- **Year review:** `reports/service.js` runs the same tools as the chat, one section at a time. The worker writes the words
  (`ai/report/section.py`) and removes a sentence whose figure isn't in the facts. An interrupted review carries on after a restart.

## 8. What a cloud model may see

```mermaid
flowchart TD
  q["A question"] --> b{"You pressed<br/>'ask the hosted model'?"}
  b -- "no (default)" --> local["Local model.<br/>Nothing leaves the laptop"]
  b -- yes --> m{"What did you allow<br/>for this provider?"}
  m -- "totals only (default)" --> agg["Totals and tax rules.<br/>No transactions, saved facts<br/>or personal documents"]
  m -- "single transactions" --> raw["Rows too"]
  agg --> c["Cloud model"]
  raw --> c
```

| Danger | What stops it |
|---|---|
| A web page that calls the app on localhost | Host and Origin are checked on both servers: `http/security.js`, `ai/worker.py` |
| A statement or web page that gives the model orders | That text is data: marked as such, and the tools can only read |
| A saved web address that points inside your network | `server/src/docs/url-guard.js` checks every address and redirect |
| A payment note that imitates the model's own chat markers | `ai/llm.py` breaks the markers in every text it sends; `evals/injection/` attacks the real agent |
| A key in a file or a log | Keys live in Windows Credential Manager, or only in memory in Docker |

## 9. Data model

The main tables of `app.db`. Amounts are whole paise, dates are `YYYY-MM-DD` in Indian time.

```mermaid
erDiagram
  accounts ||--o{ imports : "statement files"
  accounts ||--o{ transactions : has
  imports ||--o{ transactions : added
  categories ||--o{ transactions : groups
  rules ||--o{ transactions : "set the category of"
  transactions ||--o| labels : "your fix"
  layout_profiles {
    text fingerprint "one per bank layout"
  }
  conversations ||--o{ messages : holds
  messages ||--o{ evidence : "rows and queries behind it"
  messages ||--o{ traces : "model calls, tokens, time"
  messages ||--o| feedback : "thumbs up or down"
  messages ||--o{ answer_cache : "replayed from"
  investment_imports ||--o{ mf_transactions : has
  investment_imports ||--o{ cg_lots : "sales and gains"
  investment_imports ||--o{ holdings : has
  investment_imports ||--o{ tax_docs : "Form 16"
  documents {
    text status "queued, ingesting, ready"
    date valid_until "left out of answers after this"
  }
  rules_packs {
    text tax_year "used only once approved"
  }
  memory_facts {
    text status "kept only once you save it"
  }
```

The schema is in `server/src/db/migrations/`, one numbered file per change.

## 10. Running it: Windows or Docker

The same code runs both ways. In Docker, all containers share one network, like a Kubernetes pod, so every address stays `127.0.0.1` and
the checks in section 8 need no exceptions.

```mermaid
flowchart LR
  b["Browser on Windows"] -- "127.0.0.1:8700 (your data)<br/>127.0.0.1:8710 (demo)" --> net
  subgraph net["One shared network: only these two ports are published"]
    direction TB
    server["server<br/>Node 24"]
    worker["worker<br/>Python 3.14"]
    llm["llm<br/>llama.cpp, CUDA"]
    embed["embed"]
    rerank["rerank"]
    subgraph demo["profile: demo"]
      seed["demo-seed<br/>runs once"] --> ds["demo-server"] --> fill["demo-fill<br/>runs once"]
      dw["demo-worker"]
    end
  end
  gpu["NVIDIA GPU"] --- llm
  models["models/<br/>read-only"] --- llm & embed & rerank
  v1[("volume: data")] --- server & worker
  v2[("volume: demo-data")] --- demo
```

Start order is by health check: models, then workers, then the demo's data, then the servers. Every container runs with a read-only file
system and no Linux capabilities, and the app's own containers don't run as root.

## 11. Folders, and where to add something

| Folder | What it holds | Start reading at |
|---|---|---|
| `server/src/app.js` | Wires the features together; no logic | here |
| `server/src/{import, categorise, dashboard, transactions, tax, investments, docs, memory, feedback, reports, chat, calculators, insights}/` | One feature each, usually `routes.js` (HTTP), a service (what happens) and `repo.js` (SQL) | the feature's `service.js` or `index.js` |
| `server/src/chat/tools/` | The tools the model can call, and their argument schemas | `index.js` |
| `server/src/lib/`, `http/`, `worker/`, `providers/` | Shared: dates, money, errors, the one client for Python, which model does what | `worker/client.js`, `providers/targets.js` |
| `ai/worker.py` | The Python routes, grouped by subject | here |
| `ai/agent/` | The chat agent as a graph | `graph.py` |
| `ai/skills/` | One Markdown file per kind of question: when to use it, which tools, how to answer | any |
| `ai/{extract, layout, categorize, invest, rag, memory, report}/` | One job each | the module `worker.py` imports |
| `web/` | `app.js` (shell), one folder per page, `lib/` (shared helpers) | `app.js` |
| `rules/` | Tax rules per year as JSON, with their tests | newest year |
| `evals/` | Scores for every model-dependent part | `gate.py` |
| `compose.yaml`, `Dockerfile`, `docker/` | The same stack in containers | `compose.yaml` |

| To add | Do this |
|---|---|
| A tool | Schema in `server/src/chat/tools/schemas.js` (or the feature's `tool-specs.js`), handler in `chat/tools/index.js`, then list it in the skills that may use it |
| A kind of question | A new file in `ai/skills/`, and questions in `evals/chat/` |
| A page | `web/<page>/index.js` exporting `init(root)`, and a line in `web/app.js` |
| A tax year | `rules/<year>.json` with tests, then approve it on the Tax page |
| A setting | `config.example.json`, read through `config.js` or `ai/config.py` |
| A cloud model | Settings page; `providers/targets.js` decides what it may see |

### Rules the code keeps

- Figures come from code, SQL or tools, never from a model.
- Amounts are whole paise; dates are `YYYY-MM-DD` in Indian time.
- Text from statements, documents and web pages is data: shown as text, never as HTML, never followed as an instruction.
- A cloud model gets totals only, unless you allow single transactions for it.
