<#
.SYNOPSIS
  Show the app on made-up data: starts the stack, builds a demo year and opens it. Your own data is not touched.
  Stop it with .\stop.ps1.
#>
$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'start.ps1')
Push-Location $PSScriptRoot
try {
  & .venv\Scripts\python tools\demo.py
  if ($LASTEXITCODE) { throw 'the demo could not be built: see the message above' }
} finally { Pop-Location }
Start-Process 'http://127.0.0.1:8710'
