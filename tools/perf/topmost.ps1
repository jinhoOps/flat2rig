# Shows every top-level window of a process above the others without taking focus (or undoes it with -Off).
#   powershell -File tools/perf/topmost.ps1 -Id 1234 [-Off]
param([Parameter(Mandatory)][int]$Id, [switch]$Off)
Add-Type -Namespace F2R -Name W -MemberDefinition @'
public delegate bool Proc(System.IntPtr h, System.IntPtr l);
[DllImport("user32.dll")] public static extern bool EnumWindows(Proc p, System.IntPtr l);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint pid);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr h);
[DllImport("user32.dll")] public static extern bool IsIconic(System.IntPtr h);
[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int cmd);
[DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr h, System.IntPtr after, int x, int y, int cx, int cy, uint flags);
'@
$handles = New-Object System.Collections.ArrayList
[void][F2R.W]::EnumWindows({ param($h, $l) $p = 0; [void][F2R.W]::GetWindowThreadProcessId($h, [ref]$p); if ($p -eq $Id -and [F2R.W]::IsWindowVisible($h)) { [void]$handles.Add($h) }; $true }, [IntPtr]::Zero)
foreach ($h in $handles) {
  if (-not $Off -and [F2R.W]::IsIconic($h)) { [void][F2R.W]::ShowWindow($h, 9) }  # SW_RESTORE: the no-activate show leaves some windows minimized
  $after = if ($Off) { [IntPtr](-2) } else { [IntPtr](-1) }
  [void][F2R.W]::SetWindowPos($h, $after, 0, 0, 0, 0, 0x13)
}
"$($handles.Count) windows"
