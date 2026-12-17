# Samples CPU / GPU / RAM of process trees for a steady-state window and prints one JSON object.
#   powershell -File tools/perf/measure.ps1 -Case A -Roots "f2r=1234" -Seconds 60 -Warmup 15 -TopmostPid 1234 -Out out.json
# Each root's whole descendant tree is measured. WebView2/Edge/Chrome processes are grouped as "gpu",
# "renderer" or "browser" (the rest), node.exe as "node", any other exe (the flat2rig window) as "app".
# cpuPct = CPU time the tree consumed during the window / wall time / logical cores (100 = every core busy).
#   It is taken from cumulative process CPU time, so it is not thrown off by sampling jitter on a busy PC.
# gpuPct = mean of the summed "GPU Engine" utilization of the tree's pids (counters per engine, so it can pass 100).
# ramMB = mean private working set. sys* = whole-PC load in the same window (context, includes other programs).
param(
  [string]$Case = "X",
  [Parameter(Mandatory)][string]$Roots,
  [int]$Seconds = 60,
  [int]$Warmup = 15,
  [string]$Out = "",
  # Keep this process's windows above the others, without taking focus: a covered window stops drawing.
  [int]$TopmostPid = 0
)
$ErrorActionPreference = "Stop"
$cores = [Environment]::ProcessorCount
function Kind($p) {
  if ($p.Name -match '^(msedgewebview2|msedge|chrome)\.exe$') {
    $of = if ($p.CommandLine -match 'tracker-webview') { "camera-" } else { "" }
    $of + $(if ($p.CommandLine -match '--type=gpu-process') { "gpu" } elseif ($p.CommandLine -match '--type=renderer') { "renderer" } else { "browser" })
  } elseif ($p.Name -eq 'node.exe') { "node" } else { "app" }
}
function Get-Procs($rootMap) {
  $all = Get-CimInstance Win32_Process
  $byPid = @{}; foreach ($p in $all) { $byPid[[int]$p.ProcessId] = $p }
  $res = @{}
  foreach ($k in $rootMap.Keys) {
    $set = New-Object System.Collections.Generic.HashSet[int]; [void]$set.Add($rootMap[$k])
    do { $n = $set.Count
      # A child is never older than its parent: an older one only carries a reused parent id.
      foreach ($p in $all) { $from = [int]$p.ParentProcessId; if ($set.Contains($from) -and $byPid[$from] -and $p.CreationDate -ge $byPid[$from].CreationDate) { [void]$set.Add([int]$p.ProcessId) } }
    } while ($set.Count -ne $n)
    foreach ($id in $set) { $p = $byPid[$id]; if ($p) { $res[$id] = @{ group = "$k.$(Kind $p)"; cpu = ([double]$p.KernelModeTime + [double]$p.UserModeTime) / 1e7 } } }
  }
  $res
}
$rootMap = @{}
foreach ($r in $Roots.Split(",")) { $k, $v = $r.Split("="); $rootMap[$k] = [int]$v }
$topmost = Join-Path $PSScriptRoot "topmost.ps1"
if ($TopmostPid) { [void](& $topmost -Id $TopmostPid) }
Start-Sleep -Seconds $Warmup
$first = @{}; $last = @{}
$t0 = Get-Date; $end = $t0.AddSeconds($Seconds)
$ram = @{}; $gpu = @{}; $sysCpu = @(); $sysGpu = @(); $n = 0
do {
  $procs = Get-Procs $rootMap
  foreach ($id in $procs.Keys) {
    if (-not $first.ContainsKey($id)) { $first[$id] = $procs[$id] }
    $last[$id] = $procs[$id]
  }
  $perf = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $procs.ContainsKey([int]$_.IDProcess) }
  $ramNow = @{}
  foreach ($p in $perf) { $g = $procs[[int]$p.IDProcess].group; $ramNow[$g] = [double]$ramNow[$g] + [double]$p.WorkingSetPrivate / 1MB }
  $gpuNow = @{}; $g3d = 0
  foreach ($e in (Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine)) {
    if ($e.Name -match 'pid_(\d+)_.*engtype_(\w+)') {
      $id = [int]$Matches[1]
      if ($Matches[2] -eq "3D") { $g3d += [double]$e.UtilizationPercentage }
      if ($procs.ContainsKey($id)) { $g = $procs[$id].group; $gpuNow[$g] = [double]$gpuNow[$g] + [double]$e.UtilizationPercentage }
    }
  }
  foreach ($g in $ramNow.Keys) { $ram[$g] += ,[double]$ramNow[$g] }
  foreach ($g in $gpuNow.Keys) { $gpu[$g] += ,[double]$gpuNow[$g] }
  $sysCpu += [double](Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'").PercentProcessorTime
  $sysGpu += $g3d
  $n++
} while ((Get-Date) -lt $end)
$elapsed = ((Get-Date) - $t0).TotalSeconds
if ($TopmostPid) { [void](& $topmost -Id $TopmostPid -Off) }
# A group absent from a sample used nothing in it.
function Mean($vals) { if (-not $vals -or $n -eq 0) { 0 } else { [math]::Round(($vals | Measure-Object -Sum).Sum / $n, 2) } }
$cpuG = @{}
foreach ($id in $last.Keys) { $g = $last[$id].group; $cpuG[$g] = [double]$cpuG[$g] + ($last[$id].cpu - $first[$id].cpu) }
$groups = @($cpuG.Keys + $ram.Keys + $gpu.Keys | Sort-Object -Unique)
$res = [ordered]@{ case = $Case; seconds = [math]::Round($elapsed); samples = $n; cores = $cores; groups = [ordered]@{} }
$tc = 0; $tg = 0; $tr = 0
foreach ($g in $groups) {
  $c = [math]::Round([double]$cpuG[$g] / $elapsed / $cores * 100, 2); $gp = Mean $gpu[$g]; $r = Mean $ram[$g]
  $res.groups[$g] = [ordered]@{ cpuPct = $c; gpuPct = $gp; ramMB = $r }
  $tc += $c; $tg += $gp; $tr += $r
}
$res.cpuTotalPct = [math]::Round($tc, 2); $res.gpuTotalPct = [math]::Round($tg, 2); $res.ramTotalMB = [math]::Round($tr, 1)
$res.sysCpuPct = [math]::Round(($sysCpu | Measure-Object -Average).Average, 2); $res.sysGpu3dPct = [math]::Round(($sysGpu | Measure-Object -Average).Average, 2)
$json = $res | ConvertTo-Json -Depth 5
if ($Out) { $json | Set-Content -Encoding utf8 $Out }
$json
