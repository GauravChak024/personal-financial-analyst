# models/

Model weights for this project only. Everything in this folder except this file and `manifest.json` is git-ignored.

| Role | File | Source (Hugging Face) | Size | License | Runs on | Port |
|---|---|---|---:|---|---|---:|
| LLM (default) | `Qwen3.5-9B-Q4_K_M.gguf` | `unsloth/Qwen3.5-9B-GGUF` | 5.68 GB | Apache-2.0 | GPU | 8090 |
| LLM for a smaller GPU (optional) | `Qwen3.5-4B-Q4_K_M.gguf` | `unsloth/Qwen3.5-4B-GGUF` | 2.74 GB | Apache-2.0 | GPU | 8090 |
| Embeddings | `Qwen3-Embedding-0.6B-Q8_0.gguf` | `Qwen/Qwen3-Embedding-0.6B-GGUF` | 0.64 GB | Apache-2.0 | CPU | 8091 |
| Reranker | `bge-reranker-v2-m3-Q8_0.gguf` | `gpustack/bge-reranker-v2-m3-GGUF` | 0.64 GB | Apache-2.0 | CPU | 8092 |

`manifest.json` holds the expected SHA-256 of each file (from Hugging Face's LFS metadata);
`tools/models.py verify` checks the downloads against it, and `tools/models.py download` resumes interrupted downloads.

The inference engine is llama.cpp b12317 (CUDA 13), copied into `runtime/llama.cpp/` (also git-ignored).
