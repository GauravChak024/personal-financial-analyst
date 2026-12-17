# Decisions

The choices that shaped the project: what was picked, what it was compared with, why, what it costs, and what would change it. The numbers come
from [EVALS.md](EVALS.md).

## Foundations

### 1. Local first, one user

**Chosen:** data, models and search run on the laptop. A cloud model is optional and sees totals only.

| | Local | Web app with a hosted model |
|---|---|---|
| Privacy | statements never leave the machine | every question goes to a provider |
| Model | 9B | frontier |
| Running it | one laptop | servers, sign-in, tenants |

**Why:** bank statements and tax papers are the most private data a person has, and a small model is enough when code does the arithmetic.
**Cost:** 8 GB of graphics memory shapes everything: context length, thinking only when needed, typed tools.
**Would change if:** more than one person used it.

### 2. Node owns the data, Python runs the AI

**Chosen:** Node is the only process that opens the database, and it does all the arithmetic. A Python worker does what needs a model, a PDF parser or an index.
**Instead of:** all Python (one process, but the money logic and the AI code would share a database connection) or all Node (the PDF, vector and ML
libraries are missing or thin).
**Why:** one writer and one place for figures make correctness and security easier to argue.
**Cost:** an HTTP hop and a request shape per feature.

### 3. SQLite, not Postgres

**Chosen:** one file through Node's built-in driver, with numbered SQL migrations.
**Why:** one user, one writer, full transactions, nothing to install. The model's SQL also runs on plain views.
**Cost:** no row-level security and no second writer.
**Would change if:** it became multi-user. Then Postgres with row-level security.

### 4. Money is whole paise

**Chosen:** signed integers, negative for money out.
**Instead of:** floats, where 0.1 + 0.2 is not 0.3, or decimals, which neither SQLite nor JavaScript has.
**Why:** a statement is accepted only if every balance matches exactly.

### 5. llama.cpp serves the models

| | llama.cpp | Ollama | vLLM |
|---|---|---|---|
| Control of context, cache precision, GPU layers | full | partial | full |
| 8 GB laptop GPU | yes | yes | wants more |
| Many users at once | modest | modest | best |

**Why:** the memory budget is tight enough to need exact control. Above about 7.7 GB in use, prompt reading gets 13 to 28 times slower.
**Would change if:** it had to serve many users: vLLM.

### 6. Qwen3.5-9B at 4 bits, 64K context

**Chosen:** the 9B with an 8-bit KV cache. **Instead of:** the 4B (faster, weaker at picking and wording) or 128K context (fits only with a 4-bit cache, on the
edge of the memory limit). Thinking is off for lookups and on for SQL, where it took accuracy from 78% to 100%.

### 7. No front-end framework

**Chosen:** plain ES modules and one stylesheet. **Why:** a handful of forms, tables and one chat stream. No build step, and a strict content policy is
easy to keep. **Cost:** more DOM code by hand.

### 8. Localhost is not a security boundary

**Chosen:** both servers check the Host header, and Node checks the Origin. **Why:** any web page can send requests to 127.0.0.1, or point its own name there.

## Statements

### 9. One layout reader for every bank

| | A parser per bank | The model reads every row | The model reads the layout once |
|---|---|---|---|
| New bank | new code | works | works |
| Wrong digits | no | possible, and silent | no: code reads the numbers |
| Cost per file | none | many calls | one call, then none |

**Chosen:** the last. The model sees a sample with names and account numbers hidden, and only says which column means what.

### 10. The balance check decides, not the model

**Chosen:** a file is saved only if every balance follows from the one before, or the statement's own totals match. **Why:** it catches a misread column, a lost row
and a wrong sign without knowing the bank. **Cost:** a file with neither a balance nor totals waits for you.

### 11. Password-protected files are refused

**Chosen:** you save an open copy. **Why:** the app never has to hold a statement password.

## Categories

### 12. Rules, then XGBoost, then the model, then you

**Why this order:** cheap and certain first. A month of known merchants needs no model call at all.

**The surprise:** XGBoost was 100% right on merchants it had seen and 59% right on new ones, *at the same high confidence*. Calibrating the probabilities didn't
help. So its answer counts only for a merchant it was trained on; everything else goes to the LLM with your most similar past corrections. New merchants went from 67% to 87%.

**Cost:** a new merchant always costs a model call.

### 13. A new model must beat the old one

**Chosen:** retraining holds back the most recent transactions, and the new version is used only if it does at least as well on them. **Instead of:** a random split, which leaks the
future into training.

## The agent

### 14. LangGraph for the loop

| | LangGraph | Own loop | Role-play agents (CrewAI) |
|---|---|---|---|
| Every step decided by code | yes | yes | no |
| Saved state, streaming | built in | to build | partly |
| Tokens on a 9B | one short context | same | several agents talking |

**Why:** a small model needs a short, explicit path. **Would change if:** the graph stayed this simple forever; then a plain loop is less code.

### 15. MCP for the tools

**Chosen:** the tools live in Node, next to the data, and the agent reaches them over MCP. **Instead of:** functions inside the agent, which would give Python the database.
**Why:** each tool is defined and checked once, for our agent and any other client. **Cost:** a protocol hop of a few milliseconds.

### 16. Typed tools first, SQL second

**Chosen:** common questions have a tool with checked arguments; only the rest becomes SQL. The SQL goes through a tokenizer check, then a separate process with a
read-only connection, where SQLite itself refuses any table that isn't allowed. **Why two guards:** the first gives the model an error it can act on, the second can't be
talked around.

### 17. Every figure is checked

**Chosen:** after an answer is written, each amount and count must be in a tool result, or be a sum or difference of a few of them. One retry, then a visible warning.
**Instead of:** asking a second model, which costs seconds and can be wrong the same way.
**Cost:** it proves a figure came from the data, not that it answers the question. The evals cover that.

## Tax

### 18. Tax is code, and the rules are data

**Chosen:** slabs, rates and limits are JSON files per year with their own tests, taken from official text. A year is usable only after its tests pass and you approve it.
**Instead of:** letting the model compute (wrong) or hard-coding the numbers (a code change every budget). **Check:** a second calculator in Python, written separately,
must agree to the rupee.

### 19. The model reads the papers, code checks them

**Chosen:** a broker's file or a Form 16 is mapped by the model, and accepted only if its own totals add up.

## Documents

### 20. Keyword and vector search, then a reranker

| | Right section first | Can it say "not found"? |
|---|---|---|
| Vectors only | 94% | refuses 19% of answerable questions |
| Keywords + vectors | 94% | the same |
| **Both, then a cross-encoder** | **98%** | refuses 6% |

The reranker runs on the CPU, so it only runs when the two searches disagree (38% of questions). Worst case 1.8 s, average 0.85 s.

### 21. FAISS and FTS5, not a vector database

**Chosen:** two files beside the app. **Instead of:** Postgres with pgvector (rows and vectors in one transaction, but a server to run) or a hosted store (the text leaves the
laptop). **Cost:** two stores to keep in step, so the index can always be rebuilt from the files. **Would change if:** it became multi-user: pgvector.

### 22. Documents expire, but are never deleted for you

**Chosen:** optional first and last valid days. Expired documents leave the search, and the answer says so. **Instead of:** ranking newer ones higher, which still lets an
expired policy win sometimes.

## Memory

### 23. Facts are kept only when you say so

**Chosen:** the app suggests a fact, and you press Save. **Instead of:** saving silently, which turns one misread sentence into a lasting mistake.

### 24. Old questions become summary lines

**Chosen:** the last six questions stay word for word; older ones become one line each, whose figures are copied by code. **Why:** a long verbatim history made the
9B mix up merchants. **Measured:** 40 questions in one chat within 8K tokens, and it still recalled the third answer exactly.

### 25. A thumbs-down becomes a test

**Chosen:** a person rewrites the question on made-up data, and it joins the eval set. **Instead of:** using real questions, which would put private data in git.

## Planning ahead

### 26. Calculators, not generated code

**Chosen:** six typed calculators with tests against closed formulas. **Instead of:** running code the model writes, where a wrong formula looks as confident as a right one.
**Learned:** on "prepay or invest" the model got both figures right and the conclusion wrong. The tool now makes the comparison too.

### 27. A report keeps only what it can prove

**Chosen:** each section is written from its own tool results, and a sentence whose figure isn't there is removed. **Why stricter than the chat:** a saved report gets
read later, without the evidence beside it. **Measured:** 33 of 33 planted errors caught, no false alarms.

## Speed, insight and safety

### 28. The answer cache is exact

**Chosen:** a repeated question is replayed only if the data, the date, the model, your facts and the code are all unchanged. **Instead of:** matching by meaning, where
"March" and "May" are neighbours. **Measured:** about 4 s down to about 10 ms.

### 29. Code draws the charts

**Chosen:** a chart is made from the same rows as the answer. **Instead of:** the model writing chart code, which could disagree with its own sentence.

### 30. Hostile text is tested, not assumed

**Chosen:** a set of attacks hidden in payment notes and documents, run against the real agent. **What it found:** the model ignored "ignore all previous
instructions", but obeyed a note containing its own chat markers (`<|im_start|>system`), because the template turned them into a real system turn. The markers are now
broken in every text sent to a model. **Cost:** none measurable. **Limit:** it covers the attacks we thought of.

### 31. A gate, run by hand

**Chosen:** one command compares every score with a stored baseline. **Instead of:** running it in CI, which would need a GPU runner. CI runs the unit tests.

## Packaging

### 32. All containers share one network

**Chosen:** like a Kubernetes pod, so every address stays 127.0.0.1. **Instead of:** a name per service, the usual way. The app calls a model "local" only on a loopback address,
and both servers refuse other hosts; names would need an exception in each. **Cost:** services can't be scaled one by one.

### 33. The database lives in a Docker volume

**Instead of:** the Windows folder, where SQLite's shared-memory file isn't reliable and the database could be damaged.
