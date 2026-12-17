# Minimizes (or with -Restore, restores) the main window of one process; its camera window is left alone.
#   powershell -File tools/perf/minimize.ps1 -Id 1234 [-Restore]
param([Parameter(Mandatory)][int]$Id, [switch]$Restore)
Add-Type -Namespace F2R -Name M -MemberDefinition @'
public delegate bool Proc(System.IntPtr h, System.IntPtr l);
[DllImport("user32.dll")] public static extern bool EnumWindows(Proc p, System.IntPtr l);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint pid);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr h);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(System.IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int cmd);
'@
$handles = New-Object System.Collections.ArrayList
[void][F2R.M]::EnumWindows({ param($h, $l)
  $p = 0; [void][F2R.M]::GetWindowThreadProcessId($h, [ref]$p)
  if ($p -eq $Id) { $sb = New-Object System.Text.StringBuilder 256; [void][F2R.M]::GetWindowText($h, $sb, 256); if ($sb.ToString() -eq "flat2rig") { [void]$handles.Add($h) } }
  $true }, [IntPtr]::Zero)
foreach ($h in $handles) { [void][F2R.M]::ShowWindow($h, $(if ($Restore) { 9 } else { 6 })) }
"$($handles.Count) windows"
