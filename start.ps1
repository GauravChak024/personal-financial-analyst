<#
.SYNOPSIS
  Start the Personal Financial Analyst stack: llama-servers (LLM on GPU, embeddings + reranker on CPU),
  then the Python worker and the Node server.

.EXAMPLE
  .\start.ps1                        # everything, default LLM (Qwen3.5-9B)
  .\start.ps1 -Llm llm_small         # use the 4B model instead
  .\start.ps1 -Only llm              # just one server (llm | llm_small | embed | rerank)
  .\start.ps1 -Only llm -Extra '-c','65536'   # one-off flag override (for measurements)
  .\start.ps1 -Status                # what's running, VRAM

  Stop with .\stop.ps1. Settings: config.example.json, overridden by config.json (git-ignored).
#>
param(
  [string]$Llm = 'llm',
  [string[]]$Only = @(),
  [string[]]$Extra = @(),
  [switch]$Status
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
. (Join-Path $root 'tools\stack.ps1')

$cfg = Get-PfaConfig $root
if ($Status) { Show-PfaStatus $cfg; return }

$targets = if ($Only.Count) { $Only } else { @($Llm, 'embed', 'rerank') }
$gpuTargets = @($targets | Where-Object { $cfg.servers.$_ -and -not $cfg.servers.$_.cpuOnly })
if ($gpuTargets.Count -gt 1) { throw "Only one LLM on the GPU at a time (asked for: $($gpuTargets -join ', '))." }

# One LLM on the GPU at a time: refuse if a llama-server that isn't ours is running.
if ($gpuTargets.Count) {
  $foreign = Get-ForeignLlamaServers $root
  if ($foreign) {
    throw ("Another llama-server is running (PID $($foreign.ProcessId -join ', '): $($foreign[0].ExecutablePath)). " +
           "Stop it first so two models don't share the 8 GB GPU.")
  }
}

New-Item -ItemType Directory -Force (Join-Path $root 'logs') | Out-Null
foreach ($name in $targets) {
  Start-PfaLlamaServer -Root $root -Cfg $cfg -Name $name -Extra $Extra
}

if ($gpuTargets.Count) {
  $vram = Get-VramUsedMiB
  $limit = [int]$cfg.llamaServer.vramSpillMiB
  if ($vram -gt $limit) {
    Write-Warning "GPU memory in use: $vram MiB (> $limit MiB). Windows may spill into shared memory and prompt reading collapses. Lower -c, use q4_0 KV or the 4B model."
  } else {
    Write-Host "GPU memory in use: $vram MiB (limit $limit MiB) - OK"
  }
}

foreach ($svc in @(
    @{ Name = 'ai-worker'; Exe = (Join-Path $root '.venv\Scripts\python.exe'); Args = @('-m', 'uvicorn', 'ai.worker:app', '--host', $cfg.aiWorker.host, '--port', "$($cfg.aiWorker.port)"); Port = $cfg.aiWorker.port },
    @{ Name = 'server'; Exe = 'node'; Args = @('server/src/main.js'); Port = $cfg.app.port })) {
  if ($Only.Count) { break }
  Start-PfaProcess -Root $root -Name $svc.Name -Exe $svc.Exe -Arguments $svc.Args -Port $svc.Port
}
Show-PfaStatus $cfg
