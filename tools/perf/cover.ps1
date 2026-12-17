# Covers the main window of one process with a plain window of our own until this script is stopped; it
# takes no focus and no input.   powershell -File tools/perf/cover.ps1 -Id 1234
param([Parameter(Mandatory)][int]$Id)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text; using System.Windows.Forms;
public class Cover : Form {
  delegate bool Proc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool EnumWindows(Proc p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle |= 0x08000000 | 0x80; return p; } }
  public static void Over(uint id) {
    var rect = new Rect(); bool found = false;
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p == id) { var s = new StringBuilder(256); GetWindowText(h, s, 256); if (s.ToString() == "flat2rig") { GetWindowRect(h, out rect); found = true; } } return true; }, IntPtr.Zero);
    if (!found) throw new Exception("no window");
    var form = new Cover { FormBorderStyle = FormBorderStyle.None, ShowInTaskbar = false, Text = "flat2rig perf cover" };
    form.Shown += (o, e) => SetWindowPos(form.Handle, (IntPtr)(-1), rect.L - 8, rect.T - 8, rect.R - rect.L + 16, rect.B - rect.T + 16, 0x10);
    Application.Run(form);
  }
}
'@
[Cover]::Over($Id)
