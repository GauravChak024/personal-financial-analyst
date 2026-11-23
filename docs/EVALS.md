# Measurements

Everything here is on made-up data with known answers, graded by code, on the local Qwen3.5-9B (4-bit) and a laptop RTX 5070 with 8 GB, unless it says otherwise.

## Choosing the context length

Speed at real depth, without a prompt cache. The desktop itself uses about 0.8 GB.

| Context, cache | GPU memory | Reading at 1K / 30K / 60K tokens | Writing, at the start → deepest |
|---|---|---|---|
| 32K, 8-bit | 6.7 GB | 2,861 / 2,652 / – tok/s | 59 → 51 tok/s |
| **64K, 8-bit** | 7.5 GB | 2,826 / 2,738 / 2,416 | 58 → 48 |
| 128K, 8-bit | 7.8 GB | **220 / 99 / –** | 28 → 21 |
| 128K, 4-bit | 7.7 GB | 2,718 / 2,669 / 2,380 | 59 → 37 |

There is a cliff between 7.72 and 7.79 GB. Past it Windows moves memory to the system and reading gets 13 to 28 times slower. Measured by `evals/tune.py`.
