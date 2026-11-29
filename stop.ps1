<#
.SYNOPSIS
  Stop this project's processes only: the demo copy, the model servers from runtime\, the AI worker and the Node server.
  Other llama-servers on this machine are left alone.
#>
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
. (Join-Path $root 'tools\stack.ps1')
& (Join-Path $root '.venv\Scripts\python.exe') (Join-Path $root 'tools\demo.py') --stop
Stop-PfaStack $root
