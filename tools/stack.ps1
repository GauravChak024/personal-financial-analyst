# Helpers shared by start.ps1 / stop.ps1. Windows PowerShell 5.1 compatible.

function Get-PfaConfig([string]$Root) {
  $cfg = Get-Content (Join-Path $Root 'config.example.json') -Raw | ConvertFrom-Json
  $override = Join-Path $Root 'config.json'
  if (Test-Path $override) {
    $o = Get-Content $override -Raw | ConvertFrom-Json
    foreach ($p in $o.PSObject.Properties) {
      if ($p.Name -eq 'servers') {
        foreach ($s in $p.Value.PSObject.Properties) {
          $cfg.servers | Add-Member -NotePropertyName $s.Name -NotePropertyValue $s.Value -Force
        }
      } else {
        $cfg | Add-Member -NotePropertyName $p.Name -NotePropertyValue $p.Value -Force
      }
    }
  }
  return $cfg
}

function ConvertTo-ArgString([string[]]$Items) {
  # Start-Process joins an array without quoting; paths here contain spaces ("Personal Codes").
  ($Items | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
}

function Get-PidFile([string]$Root) { Join-Path $Root 'logs\pids.json' }

# logs\pids.json: name -> { pid, started }. Windows reuses PIDs, so a PID alone may point at someone else's process
# later; we only ever stop a process whose start time still matches what we recorded.
function Read-Pids([string]$Root) {
  $f = Get-PidFile $Root
  $h = @{}
  if (Test-Path $f) {
    (Get-Content $f -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object {
      if ($_.Value -is [System.Management.Automation.PSCustomObject]) { $h[$_.Name] = $_.Value }  # old format (bare PID) is ignored
    }
  }
  return $h
}

function Get-ProcessStartKey([int]$ProcId) {
  $p = Get-Process -Id $ProcId -ErrorAction SilentlyContinue
  if ($p) { try { return $p.StartTime.ToUniversalTime().ToString('o') } catch {} }
  return $null
}

function Save-Pid([string]$Root, [string]$Name, [int]$ProcId) {
  $h = Read-Pids $Root
  $h[$Name] = [pscustomobject]@{ pid = $ProcId; started = (Get-ProcessStartKey $ProcId) }
  $h | ConvertTo-Json | Set-Content -Encoding utf8 (Get-PidFile $Root)
}

function Get-OurRuntimeDir([string]$Root) { (Resolve-Path (Join-Path $Root 'runtime')).Path }

function Get-ForeignLlamaServers([string]$Root) {
  $ours = Get-OurRuntimeDir $Root
  Get-CimInstance Win32_Process -Filter "Name = 'llama-server.exe'" |
    Where-Object { -not $_.ExecutablePath -or -not $_.ExecutablePath.StartsWith($ours, [StringComparison]::OrdinalIgnoreCase) }
}

function Test-PortListening([int]$Port) {
  [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
}

function Wait-Health([string]$Url, $Proc, [int]$TimeoutSec, [string]$Log) {
  for ($i = 0; $i -lt $TimeoutSec; $i++) {
    Start-Sleep 1
    if ($Proc.HasExited) {
      if ($Log -and (Test-Path $Log)) { Get-Content $Log -Tail 25 }
      throw "Process exited during startup (code $($Proc.ExitCode)). Log: $Log"
    }
    try {
      $r = Invoke-RestMethod $Url -TimeoutSec 2
      if (-not $r.status -or $r.status -eq 'ok') { return $i }
    } catch {}
  }
  throw "Not healthy after $TimeoutSec s: $Url (log: $Log)"
}

function Start-PfaLlamaServer([string]$Root, $Cfg, [string]$Name, [string[]]$Extra) {
  $s = $Cfg.servers.$Name
  if (-not $s) { throw "Unknown server '$Name'. Known: $($Cfg.servers.PSObject.Properties.Name -join ', ')" }
  $bin = Join-Path $Root $Cfg.llamaServer.binary
  # Models live in models\ (relative); an absolute path works too, for a model kept elsewhere.
  $model = if ([IO.Path]::IsPathRooted($s.model)) { $s.model } else { Join-Path $Root $s.model }
  if (-not (Test-Path $bin)) { throw "llama-server not found: $bin" }
  if (-not (Test-Path $model)) { throw "Model not found: $model  (run: python tools/models.py download)" }
  $port = [int]$s.port
  if (Test-PortListening $port) { Write-Host "${Name}: port $port already in use, assuming it's running"; return }

  $list = @('-m', $model) + @($s.args) + @('--host', $Cfg.llamaServer.host, '--port', "$port", '--metrics', '--alias', $Name)
  if (-not $s.cpuOnly) { $list += $Extra }   # one-off overrides apply to the GPU model only
  $log = Join-Path $Root "logs\llama-$Name.log"
  Write-Host "${Name}: $($s.description) on :$port"
  # CPU-only servers would still open a CUDA context (~180 MB VRAM each); hide the GPU from them.
  $prevCuda = $env:CUDA_VISIBLE_DEVICES
  if ($s.cpuOnly) { $env:CUDA_VISIBLE_DEVICES = '-1' }
  try {
    $proc = Start-Process -FilePath $bin -ArgumentList (ConvertTo-ArgString $list) -RedirectStandardError $log `
             -RedirectStandardOutput "$log.out" -WindowStyle Hidden -PassThru
  } finally { $env:CUDA_VISIBLE_DEVICES = $prevCuda }
  Save-Pid $Root "llama-$Name" $proc.Id
  $t = Wait-Health "http://$($Cfg.llamaServer.host):$port/health" $proc 600 $log
  Write-Host "${Name}: ready after ${t}s (PID $($proc.Id))"
}

function Start-PfaProcess([string]$Root, [string]$Name, [string]$Exe, [string[]]$Arguments, [int]$Port) {
  if (Test-PortListening $Port) { Write-Host "${Name}: port $Port already in use, assuming it's running"; return }
  $log = Join-Path $Root "logs\$Name.log"
  $proc = Start-Process -FilePath $Exe -ArgumentList (ConvertTo-ArgString $Arguments) -WorkingDirectory $Root `
           -RedirectStandardError $log -RedirectStandardOutput "$log.out" -WindowStyle Hidden -PassThru
  Save-Pid $Root $Name $proc.Id
  $t = Wait-Health "http://127.0.0.1:$Port/health" $proc 120 $log
  Write-Host "${Name}: ready after ${t}s on :$Port (PID $($proc.Id))"
}

function Get-VramUsedMiB {
  # Read all output first: `| Select-Object -First 1` stops the pipeline early, Windows kills nvidia-smi, and the
  # script then ends with exit code -1 (shown as 255) even when everything worked.
  $out = @(& nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits)
  [int]$out[0]
}

function Show-PfaStatus($Cfg) {
  Write-Host ''
  # Several profiles share a port (llm, llm_long, llm_small all use the GPU port): one row per port,
  # naming the profile that is actually loaded (llama-server reports its --alias as the model id).
  $byPort = [ordered]@{}
  foreach ($p in $Cfg.servers.PSObject.Properties) {
    $port = "$($p.Value.port)"   # string key: an [ordered] dictionary treats an int key as a position
    if (-not $byPort.Contains($port)) { $byPort[$port] = @() }
    $byPort[$port] += $p.Name
  }
  foreach ($port in $byPort.Keys) {
    $label = if ($byPort[$port].Count -gt 1) { 'llm' } else { $byPort[$port][0] }
    $state = 'stopped'
    if (Test-PortListening $port) {
      try { $m = Invoke-RestMethod "http://127.0.0.1:$port/v1/models" -TimeoutSec 2; $state = "up: $($m.data[0].id)" } catch { $state = 'port open, not answering' }
    }
    Write-Host ("  {0,-10} :{1}  {2}" -f $label, $port, $state)
  }
  foreach ($svc in @(@{ n = 'ai-worker'; p = $Cfg.aiWorker.port }, @{ n = 'server'; p = $Cfg.app.port })) {
    Write-Host ("  {0,-10} :{1}  {2}" -f $svc.n, $svc.p, $(if (Test-PortListening $svc.p) { 'up' } else { 'stopped' }))
  }
  Write-Host ("  GPU memory in use: {0} MiB" -f (Get-VramUsedMiB))
}

function Stop-PfaStack([string]$Root) {
  $stopped = Stop-RecordedProcesses $Root
  Stop-StrayLlamaServers $Root -Except $stopped
  $f = Get-PidFile $Root
  if (Test-Path $f) { Remove-Item $f }
}

# Returns the PIDs it stopped.
function Stop-RecordedProcesses([string]$Root) {
  $done = @()
  $pids = Read-Pids $Root
  foreach ($k in $pids.Keys) {
    $e = $pids[$k]
    $now = Get-ProcessStartKey ([int]$e.pid)
    if (-not $now) { continue }                                     # already gone
    if ($now -ne $e.started) { Write-Host "Skipped ${k}: PID $($e.pid) now belongs to another process"; continue }
    & taskkill /PID $e.pid /T /F | Out-Null   # /T: orphaned children happen on Windows 
    if ($LASTEXITCODE -eq 0) {
      $done += [int]$e.pid
      Write-Host "Stopped $k (PID $($e.pid))"
    } else { Write-Warning "Could not stop $k (PID $($e.pid))" }
  }
  return ,$done
}

# Any llama-server started from our runtime\ that lost its pid entry (never someone else's: a different executable path).
# -Except: PIDs just stopped, which Windows may still list for a moment while they exit.
function Stop-StrayLlamaServers([string]$Root, [int[]]$Except = @()) {
  $ours = Get-OurRuntimeDir $Root
  Get-CimInstance Win32_Process -Filter "Name = 'llama-server.exe'" |
    Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($ours, [StringComparison]::OrdinalIgnoreCase) } |
    Where-Object { $Except -notcontains [int]$_.ProcessId } |
    ForEach-Object { & taskkill /PID $_.ProcessId /T /F | Out-Null; Write-Host "Stopped stray llama-server (PID $($_.ProcessId))" }
}
