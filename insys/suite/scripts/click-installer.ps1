# Windows: goes through the installer's own window the way a person does, and takes a picture of
# each step. The other check (check-install.ps1) runs the installer without its window; this one
# is for what only the window has: the page with a tick box for each app, its "Select all" and
# "Clear all" buttons, the refusal to go on with no app ticked, and the hand-over of the ticked
# boxes to the installation. The buttons and boxes are found and pressed through the same window
# messages a mouse click ends in, so nothing depends on where the window is on the screen.
# Run from insys/suite after `npm run dist:win`, on a computer where the suite is not installed.
#
#   powershell -File scripts/click-installer.ps1 -Apps sheets,writer -Pictures dist\installer-pictures
#
# It installs for the current user, into the folder the installer proposes, with only the apps
# named; check-install.ps1 -Check then looks at what was installed.
param([string[]]$Apps = @('sheets', 'writer'), [string]$Pictures = 'dist\installer-pictures')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
namespace InSys {
  public class Control {
    public IntPtr Handle; public string Kind; public string Name; public bool Visible;
  }
  public static class Win {
    delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr lParam);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder text, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "SendMessageTimeoutW")] static extern IntPtr SendMessageTimeoutText(IntPtr hWnd, uint msg, IntPtr wParam, StringBuilder lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "SendMessageTimeoutW")] static extern IntPtr SendMessageTimeoutPlain(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr hWnd, int index);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "PostMessageW")] static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr hWnd);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out Rect rect);

    static string ClassOf(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
    static string TextOf(IntPtr h) {
      var s = new StringBuilder(2048); IntPtr r;
      SendMessageTimeoutText(h, 0x000D /* WM_GETTEXT */, (IntPtr)2048, s, 2 /* give up if it hangs */, 2000, out r);
      return s.ToString().Replace("&", "");
    }
    /** The visible top-level windows of a program: the installer's window, and a message it shows. */
    public static List<IntPtr> Windows(int pid) {
      var found = new List<IntPtr>();
      EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p == (uint)pid && IsWindowVisible(h)) found.Add(h); return true; }, IntPtr.Zero);
      return found;
    }
    public static string Title(IntPtr h) { return TextOf(h); }
    /** Where a window is on the screen: left, top, right, bottom. */
    public static int[] Place(IntPtr h) { Rect r; if (!GetWindowRect(h, out r)) return null; return new int[] { r.Left, r.Top, r.Right, r.Bottom }; }
    /** Every control inside a window, with what it is (button, tick box, choice, text) and what it says. */
    public static List<Control> Controls(IntPtr window) {
      var found = new List<Control>();
      EnumChildWindows(window, (h, l) => {
        string cls = ClassOf(h), kind = cls;
        if (cls == "Button") {
          int type = GetWindowLong(h, -16 /* GWL_STYLE */) & 0xF;
          kind = (type == 2 || type == 3 || type == 5 || type == 6) ? "tick box" : (type == 4 || type == 9) ? "choice" : type == 7 ? "frame" : "button";
        } else if (cls == "Static") kind = "text";
        found.Add(new Control { Handle = h, Kind = kind, Name = TextOf(h), Visible = IsWindowVisible(h) });
        return true;
      }, IntPtr.Zero);
      return found;
    }
    public static bool Enabled(IntPtr h) { return IsWindowEnabled(h); }
    public static void SetTicked(IntPtr h, bool on) { IntPtr r; SendMessageTimeoutPlain(h, 0x00F1 /* BM_SETCHECK */, (IntPtr)(on ? 1 : 0), IntPtr.Zero, 2, 2000, out r); }
    public static bool Ticked(IntPtr h) { IntPtr r; SendMessageTimeoutPlain(h, 0x00F0 /* BM_GETCHECK */, IntPtr.Zero, IntPtr.Zero, 2, 2000, out r); return r == (IntPtr)1; }
    /** A press of a button, as the button reports it to its window. Does not wait for what the press sets off. */
    public static void Press(IntPtr h) { PostMessage(GetParent(h), 0x0111 /* WM_COMMAND */, (IntPtr)(GetDlgCtrlID(h) & 0xFFFF), h); }
    /** A click of the mouse on a control (a tick box or a choice changes its state as it does for a person). */
    public static void Click(IntPtr h) {
      IntPtr at = (IntPtr)((6 << 16) | 6);
      PostMessage(h, 0x0201 /* WM_LBUTTONDOWN */, (IntPtr)1, at);
      PostMessage(h, 0x0202 /* WM_LBUTTONUP */, IntPtr.Zero, at);
    }
  }
}
'@

$Apps = @($Apps | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
$all = Get-Content (Join-Path $PSScriptRoot '..\apps\apps.json') -Raw | ConvertFrom-Json
foreach ($id in $Apps) { if (-not ($all | Where-Object { $_.id -eq $id })) { throw "'$id' is not an app of the suite." } }
$setup = Get-ChildItem -Path (Join-Path $PSScriptRoot '..\dist') -Filter 'InSys-Suite-*-win-x64.exe' | Select-Object -First 1
if (-not $setup) { throw 'There is no installer in dist.' }
New-Item -ItemType Directory -Force -Path $Pictures | Out-Null
$Pictures = (Resolve-Path $Pictures).Path

# The controls of one kind that are on the installer's windows now.
function Get-Controls($kind) {
  $found = @()
  foreach ($w in [InSys.Win]::Windows($script:setupId)) {
    foreach ($c in [InSys.Win]::Controls($w)) { if ($c.Visible -and $c.Kind -eq $kind) { $found += $c } }
  }
  return $found
}
function Find-Control($kind, $pattern) { Get-Controls $kind | Where-Object { $_.Name -match $pattern } | Select-Object -First 1 }
# Waits for a control; $null when it does not come.
function Wait-Control($kind, $pattern, $seconds = 30) {
  for ($i = 0; $i -lt $seconds * 4; $i++) {
    $c = Find-Control $kind $pattern
    if ($c) { return $c }
    if ($script:running.HasExited) { return $null }
    Start-Sleep -Milliseconds 250
  }
  return $null
}
# What the installer's page says now, and a wait for the next page after Next was pressed: a new
# page that has stood still for half a second. (A fixed wait was too short once on GitHub's Windows
# machine: the page with the apps came a moment later, was taken for one more page before it, and
# the Next button that was looked for is called Install there.)
function Page-Text { return ((@('text', 'choice', 'tick box') | ForEach-Object { Get-Controls $_ } | ForEach-Object { $_.Name }) -join '|') }
function Wait-NextPage($before, $seconds = 20) {
  $last = $null; $same = 0
  for ($i = 0; $i -lt $seconds * 4; $i++) {
    Start-Sleep -Milliseconds 250
    if ($script:running.HasExited) { return $false }
    $now = Page-Text
    if (-not $now -or $now -eq $before) { $last = $null; $same = 0; continue }
    if ($now -eq $last) { $same++ } else { $last = $now; $same = 0 }
    if ($same -ge 2) { return $true }
  }
  return $false
}
function Press($button) {
  if (-not $button) { throw 'The button to press is not there.' }
  [InSys.Win]::Press($button.Handle)
  Start-Sleep -Milliseconds 700
}
function Is-Ticked($box) { return [InSys.Win]::Ticked($box.Handle) }
function Set-Ticked($box, [bool]$on) {
  for ($try = 0; $try -lt 3 -and (Is-Ticked $box) -ne $on; $try++) { [InSys.Win]::Click($box.Handle); Start-Sleep -Milliseconds 300 }
  if ((Is-Ticked $box) -ne $on) {
    # a window that is not in front can let a click pass; the box is then set as the click would have set it
    Write-Host "  (a click on '$($box.Name)' did not change it; its state was set directly)"
    [InSys.Win]::SetTicked($box.Handle, $on)
  }
  if ((Is-Ticked $box) -ne $on) { throw "The box '$($box.Name)' could not be changed." }
}
# A picture of the installer's windows as they are on the screen.
function Take-Picture($name) {
  $left = [int]::MaxValue; $top = [int]::MaxValue; $right = [int]::MinValue; $bottom = [int]::MinValue
  foreach ($w in [InSys.Win]::Windows($script:setupId)) {
    $r = [InSys.Win]::Place($w)
    if (-not $r -or ($r[2] - $r[0]) -lt 50) { continue }
    $left = [Math]::Min($left, $r[0]); $top = [Math]::Min($top, $r[1])
    $right = [Math]::Max($right, $r[2]); $bottom = [Math]::Max($bottom, $r[3])
  }
  $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  if ($right -le $left) { $left = $screen.Left; $top = $screen.Top; $right = $screen.Right; $bottom = $screen.Bottom }
  $left = [Math]::Max($left - 12, $screen.Left); $top = [Math]::Max($top - 12, $screen.Top)
  $right = [Math]::Min($right + 12, $screen.Right); $bottom = [Math]::Min($bottom + 12, $screen.Bottom)
  $bitmap = New-Object System.Drawing.Bitmap(($right - $left), ($bottom - $top))
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.CopyFromScreen($left, $top, 0, 0, $bitmap.Size)
  $file = Join-Path $Pictures "$name.png"
  $bitmap.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
  $graphics.Dispose(); $bitmap.Dispose()
  Write-Host "picture: $file ($($right - $left) x $($bottom - $top))"
  # the picture also goes into the log as text, so that it can be read back where the run's files cannot be fetched
  $text = [Convert]::ToBase64String([System.IO.File]::ReadAllBytes($file))
  Write-Host "PICTURE-BEGIN $name.png"
  for ($i = 0; $i -lt $text.Length; $i += 4000) { Write-Host $text.Substring($i, [Math]::Min(4000, $text.Length - $i)) }
  Write-Host "PICTURE-END $name.png"
}
function Say-Screen {
  Write-Host "  the installer (process $script:setupId) has ended: $($script:running.HasExited)"
  foreach ($w in [InSys.Win]::Windows($script:setupId)) {
    Write-Host "  window: '$([InSys.Win]::Title($w))'"
    foreach ($c in [InSys.Win]::Controls($w)) { if ($c.Visible) { Write-Host "    $($c.Kind) '$($c.Name)'" } }
  }
}
function Exact($name) { return '^' + [regex]::Escape($name) + '$' }
function Boxes { $names = @($all | ForEach-Object { $_.name }); return @(Get-Controls 'tick box' | Where-Object { $names -contains $_.Name }) }
function Box($app) { $b = Find-Control 'tick box' (Exact $app.name); if (-not $b) { throw "There is no tick box for $($app.name)." }; return $b }

$script:running = Start-Process -FilePath $setup.FullName -PassThru
$script:setupId = $script:running.Id
try {
  # The installer checks itself first, which takes a while for a file this size.
  if (-not (Wait-Control 'button' '^(Next|Install)' 180)) { throw 'The installer did not show its window.' }
  foreach ($w in [InSys.Win]::Windows($script:setupId)) { [void][InSys.Win]::SetForegroundWindow($w) }
  Start-Sleep -Milliseconds 500

  # Step by step to the page with the apps: who to install for, then the folder.
  $step = 0
  while (-not (Find-Control 'tick box' (Exact $all[0].name))) {
    $step++
    if ($step -gt 5) { throw 'The page with the apps did not come.' }
    # the first page asks who to install for: every user of this computer, or only this one
    $mine = Find-Control 'choice' '(?i)only for me'
    if ($mine -and -not (Is-Ticked $mine)) { [InSys.Win]::Click($mine.Handle); Start-Sleep -Milliseconds 300 }
    Take-Picture "before-the-apps-$step"
    $page = Page-Text
    Press (Find-Control 'button' '^Next')
    if (-not (Wait-NextPage $page)) { throw "After Next the installer stayed on the same page (step $step)." }
  }

  # The page: a tick box for each app of the suite, all ticked on a computer that has none yet.
  $boxes = Boxes
  if ($boxes.Count -ne $all.Count) { throw "The page shows $($boxes.Count) tick boxes for $($all.Count) apps." }
  foreach ($app in $all) { if (-not (Is-Ticked (Box $app))) { throw "$($app.name) is not ticked on a first installation." } }
  Take-Picture 'apps-1-as-the-page-opens'
  Write-Host "ok  the page shows a tick box for each of the $($all.Count) apps, all ticked"

  # "Clear all", and the installer does not go on with nothing ticked.
  Press (Find-Control 'button' '^Clear all$')
  foreach ($app in $all) { if (Is-Ticked (Box $app)) { throw "'Clear all' left $($app.name) ticked." } }
  Press (Find-Control 'button' '^(Install|Next)')
  $said = Wait-Control 'text' 'Choose at least one app' 15
  if (-not $said) { throw 'With no app ticked the installer said nothing.' }
  Take-Picture 'apps-2-nothing-ticked'
  Press (Find-Control 'button' '^OK$')
  if (-not (Wait-Control 'tick box' (Exact $all[0].name) 10)) { throw 'After the message the page with the apps is gone.' }
  if (Find-Control 'text' 'Choose at least one app') { throw 'The message did not close.' }
  Write-Host 'ok  with no app ticked the installer asks for one and stays on the page'

  # "Select all" ticks every one again.
  Press (Find-Control 'button' '^Select all$')
  foreach ($app in $all) { if (-not (Is-Ticked (Box $app))) { throw "'Select all' left $($app.name) unticked." } }
  Write-Host 'ok  Select all and Clear all tick and untick every app'

  # Now the choice, made with clicks on the boxes: only the apps named.
  foreach ($app in $all) { Set-Ticked (Box $app) ($Apps -contains $app.id) }
  Take-Picture 'apps-3-the-choice'
  Press (Find-Control 'button' '^(Install|Next)')

  # The installation runs; the last page offers to start the suite, which is declined here.
  $finish = $null
  for ($i = 0; $i -lt 300 -and -not $finish -and -not $script:running.HasExited; $i++) {
    $finish = Wait-Control 'button' '^Finish$' 2
    if (-not $finish) {
      # an installer that waits on its progress page when it is done has a Next button to press
      $next = Find-Control 'button' '^Next'
      if ($next -and [InSys.Win]::Enabled($next.Handle) -and -not (Find-Control 'tick box' (Exact $all[0].name))) { Press $next }
    }
  }
  if (-not $finish) { throw 'The installation did not come to its last page.' }
  $run = Find-Control 'tick box' '^Run '
  if ($run) { Set-Ticked $run $false }
  Take-Picture 'done'
  Press $finish
  if (-not $script:running.WaitForExit(60000)) { throw 'The installer did not close.' }
  Write-Host "ok  installed through the window with: $($Apps -join ', ')"
} catch {
  Write-Host "FAILED: $_"
  try { Say-Screen; Take-Picture 'failed' } catch { Write-Host "  (no picture: $_)" }
  throw
} finally {
  if (-not $script:running.HasExited) { Stop-Process -Id $script:setupId -Force -ErrorAction SilentlyContinue }
}
