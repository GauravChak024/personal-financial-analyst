<#
.SYNOPSIS
  Stop this project's processes only: the model servers from runtime\, the AI worker and the Node server.
  Other llama-servers on this machine are left alone.
#>
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
. (Join-Path $root 'tools\stack.ps1')
Stop-PfaStack $root
