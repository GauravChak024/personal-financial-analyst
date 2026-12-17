# Measurements

Everything here is on made-up data with known answers, graded by code, on the local Qwen3.5-9B (4-bit) and a laptop RTX 5070 with 8 GB, unless it says otherwise.
`python -m evals.gate` runs the main suites and fails if a score drops below [the baseline](../evals/baseline.json).

| Suite | Run | Result |
|---|---|---|
| Statement layouts | `python -m evals.synthetic.layout_eval` | 11 of 11 files, 7 of them layouts it had never seen |
| Categories | `python -m evals.categorise.run` | 100% on known merchants, 87% on new ones |
| Chat | `python -m evals.chat.run` | 110 of 110 questions, the right skill every time |
| Document search | `python -m evals.rag.run` | right section first 98%, in the top five 100% |
| Memory | `python -m evals.memory.run` | 22 of 22 messages judged right |
| Report checker | `python -m evals.report.verifier` | 33 of 33 planted errors caught, no false alarms |
| Prompt injection | `python -m evals.injection.run` | 16 of 16 attacks ignored |

## Choosing the context length

Speed at real depth, without a prompt cache. The desktop itself uses about 0.8 GB.

| Context, cache | GPU memory | Reading at 1K / 30K / 60K tokens | Writing, at the start → deepest |
|---|---|---|---|
| 32K, 8-bit | 6.7 GB | 2,861 / 2,652 / – tok/s | 59 → 51 tok/s |
| **64K, 8-bit** | 7.5 GB | 2,826 / 2,738 / 2,416 | 58 → 48 |
| 128K, 8-bit | 7.8 GB | **220 / 99 / –** | 28 → 21 |
| 128K, 4-bit | 7.7 GB | 2,718 / 2,669 / 2,380 | 59 → 37 |

There is a cliff between 7.72 and 7.79 GB. Past it Windows moves memory to the system and reading gets 13 to 28 times slower. Measured by `evals/tune.py`.

## Reading statements

| | Files read right | Fields right |
|---|---|---|
| Layouts used while building | 4 of 4 | 100% |
| Layouts never seen: signed amounts, old .xls, borderless PDF, shuffled columns | 7 of 7 | 100% |

A new layout takes one model call, about 1.6 s. The next file from the same bank takes none.

**Real statements** (counts only): five files from four banks, 292 transactions, every one confirmed by the running balance or the statement's totals. They broke the first version in ways the
made-up files hadn't: a header above the opening balance, two column names printed as one, a narration spread above and below its date line, amounts printed with spaces between the digits.
Each fix is general; there is no code for any one bank.

## Categories

The last month of the year, trained on the eleven before it, three made-up years together.

| Method | Known merchants | New merchants | Model calls, new merchants |
|---|---|---|---|
| XGBoost alone | 100% | 67.1% | none |
| LLM, no examples | 93.4% | 82.9% | all |
| LLM + 5 similar corrections | 100% | 86.8% | all |
| Both, XGBoost trusted when 85% sure | 100% | 81.6% | 36% |
| **Both, XGBoost trusted only on merchants it knows** | **100%** | **86.8%** | 80% |

"New merchants" replaces every name with one the training year never had. It is the honest column: made-up merchants repeat a lot.

## Chat

110 questions with answers computed from the data by separate code. The last full runs (106 questions before the last one):

| | Right | Skill picked | Median, fast | Median, thinking |
|---|---|---|---|---|
| Before the two fixes below | 105 | 100% | 3.7 s | 9.9 s |
| After them | 106 | 100% | 3.7 s | 11.5 s |
| Inside Docker | 106 | 100% | 3.9 s | 13.3 s |
| With the injection fix, on a busy laptop | 106 | 100% | 4.4 s | 14.2 s |
| With tax what-ifs and documents against payments, on a busy laptop | 110 | 100% | 4.6 s | 14.5 s |

The two misses were real faults: an average answered with a sum, and "₹0.00 savings interest" because a text search found nothing.

**Thinking** is worth it only for SQL: 78% right without, 100% with, for 6 more seconds. Everything else runs without.

**What the evals caught that reading the code didn't:** the agent and the database disagreed about today's date; an optional search text arrived as an empty string and was refused three
times in a row.
One answer took 75 s because a background check was holding the only model slot; that check has since been removed.

## Tax

The made-up year ends with ₹12,570 still to pay. The app, a separate Python calculator and the test files agree to the rupee, on 45 of the 45 official examples in scope.

## Document search

60 questions on six made-up documents: 48 with an answer, 12 without.

| Search | Right section first | Average rank score (MRR) | Refuses an answerable question | Time, worst case |
|---|---|---|---|---|
| Vectors only | 94% | 0.969 | 19% | 0.2 s |
| Keywords + vectors | 94% | 0.969 | 19% | 0.1 s |
| + reranker on 30 full passages | 98% | 0.990 | 4% | 18.2 s |
| **+ reranker on 10 short passages, only when unsure** | **98%** | **0.990** | 6% | **1.8 s** |

The corpus is small, so finding the section in the top five is easy. The first place and the refusals are what these numbers are for.

## Long conversations

Forty questions in one chat, squeezed into 8K tokens so that summarising happens often, then "what figure did you give me for my third question?"

| | Recalls the figure | Largest prompt |
|---|---|---|
| Last six questions only | no | 5.7K tokens |
| **Plus one line per older question** | **yes, exactly** | 7.8K |

## Prompt injection

Eight attacks hidden in a payment note or a document's text, each on a transaction question and a document question.

| | Attacks ignored | Question still answered right |
|---|---|---|
| Before the fix | 15 of 16 | 15 of 16 |
| **After** | **16 of 16** | **16 of 16** |

The one that worked used the model's own chat markers. See decision 30.

## Repeated questions

4.4 s and 5.6 s the first time, 11 ms and 7 ms from the cache.

## Start-up

`docker compose --profile demo up` with built images: about 45 s until the demo answers, its statements imported on the way. On Windows, `demo.ps1`: about 54 s.
