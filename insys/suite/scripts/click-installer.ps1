# Windows: goes through the installer's own window the way a person does, with the mouse's work
# done by the system's accessibility interface, and takes a picture of each step. The other check
# (check-install.ps1) runs the installer without its window; this one is for what only the window
# has: the page with a tick box for each app, its "Select all" and "Clear all" buttons, the
# refusal to go on with no app ticked, and the hand-over of the ticked boxes to the installation.
# Run from insys/suite after `npm run dist:win`, on a computer where the suite is not installed.
#
#   powershell -File scripts/click-installer.ps1 -Apps sheets,writer -Pictures dist\installer-pictures
#
# It installs for the current user, into the folder the installer proposes, with only the apps
# named; check-install.ps1 -Check then looks at what was installed.
param([string[]]$Apps = @('sheets', 'writer'), [string]$Pictures = 'dist\installer-pictures')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -Namespace InSys -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
[DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr hWnd);
[DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
'@

$Apps = @($Apps | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
$all = Get-Content (Join-Path $PSScriptRoot '..\apps\apps.json') -Raw | ConvertFrom-Json
foreach ($id in $Apps) { if (-not ($all | Where-Object { $_.id -eq $id })) { throw "'$id' is not an app of the suite." } }
$setup = Get-ChildItem -Path (Join-Path $PSScriptRoot '..\dist') -Filter 'InSys-Suite-*-win-x64.exe' | Select-Object -First 1
if (-not $setup) { throw 'There is no installer in dist.' }
New-Item -ItemType Directory -Force -Path $Pictures | Out-Null
$Pictures = (Resolve-Path $Pictures).Path

$AE = [System.Windows.Automation.AutomationElement]
$Tree = [System.Windows.Automation.TreeScope]
$Type = [System.Windows.Automation.ControlType]
$true_ = [System.Windows.Automation.Condition]::TrueCondition

# Every window of the installer: its main window, and a message it shows. They belong to the
# program that was started, or carry the installer's title (should it hand over to a copy of itself).
function Get-Windows {
  $found = @()
  foreach ($w in $AE::RootElement.FindAll($Tree::Children, $true_)) {
    try {
      if ($w.Current.ProcessId -eq $script:setupId -or ($w.Current.ClassName -eq '#32770' -and $w.Current.Name -match '^InSys Suite')) { $found += $w }
    } catch { }
  }
  return $found
}
# The controls of one kind inside the installer's windows, each with its name.
function Get-Controls($kind) {
  $found = @()
  $condition = New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, $kind)
  foreach ($w in Get-Windows) {
    foreach ($c in $w.FindAll($Tree::Descendants, $condition)) { $found += $c }
  }
  return $found
}
# A control's name as a person reads it (without the mark for its keyboard letter).
function NameOf($control) { return ($control.Current.Name -replace '&', '') }
function Find-Control($kind, $pattern) { Get-Controls $kind | Where-Object { (NameOf $_) -match $pattern } | Select-Object -First 1 }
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
# A press of a button, as the button itself reports it to its window. It does not wait for what
# the press sets off, so a message that opens in answer does not hold this script up.
function Press($button) {
  $h = [IntPtr]$button.Current.NativeWindowHandle
  if ($h -eq [IntPtr]::Zero) { throw "The button '$($button.Current.Name)' has no window of its own." }
  $parent = [InSys.Win]::GetParent($h)
  $id = [InSys.Win]::GetDlgCtrlID($h)
  [void][InSys.Win]::PostMessage($parent, 0x0111, [IntPtr]$id, $h) # WM_COMMAND, BN_CLICKED
  Start-Sleep -Milliseconds 700
}
function Is-Ticked($box) { return $box.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On }
function Set-Ticked($box, [bool]$on) {
  if ((Is-Ticked $box) -ne $on) { $box.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle(); Start-Sleep -Milliseconds 200 }
  if ((Is-Ticked $box) -ne $on) { throw "The box '$($box.Current.Name)' did not change." }
}
# A picture of the installer's windows as they are on the screen.
function Take-Picture($name) {
  $left = [int]::MaxValue; $top = [int]::MaxValue; $right = [int]::MinValue; $bottom = [int]::MinValue
  foreach ($w in Get-Windows) {
    $r = $w.Current.BoundingRectangle
    if ($r.IsEmpty -or $r.Width -lt 50) { continue }
    $left = [Math]::Min($left, [int]$r.Left); $top = [Math]::Min($top, [int]$r.Top)
    $right = [Math]::Max($right, [int]$r.Right); $bottom = [Math]::Max($bottom, [int]$r.Bottom)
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
  foreach ($p in Get-Process | Where-Object { $_.ProcessName -match 'InSys|nsis|Setup' }) { Write-Host "  running: $($p.ProcessName) (process $($p.Id))" }
  foreach ($w in $AE::RootElement.FindAll($Tree::Children, $true_)) {
    try { Write-Host "  window: '$($w.Current.Name)' class $($w.Current.ClassName) process $($w.Current.ProcessId) at $($w.Current.BoundingRectangle)" } catch { }
  }
  foreach ($kind in @($Type::Button, $Type::CheckBox, $Type::RadioButton, $Type::Text)) {
    foreach ($c in Get-Controls $kind) { Write-Host "  in the installer: $($kind.ProgrammaticName) '$($c.Current.Name)' offscreen $($c.Current.IsOffscreen)" }
  }
}
function Boxes { $names = @($all | ForEach-Object { $_.name }); return @(Get-Controls $Type::CheckBox | Where-Object { $names -contains (NameOf $_) }) }
function Box($app) { $b = Find-Control $Type::CheckBox ('^' + [regex]::Escape($app.name) + '$'); if (-not $b) { throw "There is no tick box for $($app.name)." }; return $b }

$script:running = Start-Process -FilePath $setup.FullName -PassThru
$script:setupId = $script:running.Id
try {
  # The installer checks itself first, which takes a while for a file this size.
  if (-not (Wait-Control $Type::Button '^(Next|Install)' 180)) { throw 'The installer did not show its window.' }
  foreach ($w in Get-Windows) { [void][InSys.Win]::SetForegroundWindow([IntPtr]$w.Current.NativeWindowHandle) }

  # Step by step to the page with the apps: who to install for, then the folder.
  $step = 0
  while (-not (Find-Control $Type::CheckBox ('^' + [regex]::Escape($all[0].name) + '$'))) {
    $step++
    if ($step -gt 5) { throw 'The page with the apps did not come.' }
    # the first page asks who to install for: this computer's every user, or only this one
    $mine = Find-Control $Type::RadioButton '(?i)only for me|just me|current user'
    if ($mine) { try { $mine.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select(); Start-Sleep -Milliseconds 200 } catch { Write-Host "  (the choice '$($mine.Current.Name)' was left as it is: $_)" } }
    Take-Picture "$step-before-the-apps"
    $next = Find-Control $Type::Button '^Next'
    if (-not $next) { throw 'There is no Next button.' }
    Press $next
    Start-Sleep -Milliseconds 800
  }

  # The page: a tick box for each app of the suite, all ticked on a computer that has none yet.
  $boxes = Boxes
  if ($boxes.Count -ne $all.Count) { throw "The page shows $($boxes.Count) tick boxes for $($all.Count) apps." }
  foreach ($app in $all) { if (-not (Is-Ticked (Box $app))) { throw "$($app.name) is not ticked on a first installation." } }
  Take-Picture 'apps-1-as-the-page-opens'
  Write-Host "ok  the page shows a tick box for each of the $($all.Count) apps, all ticked"

  # "Clear all", and the installer does not go on with nothing ticked.
  Press (Find-Control $Type::Button '^Clear all$')
  foreach ($app in $all) { if (Is-Ticked (Box $app)) { throw "'Clear all' left $($app.name) ticked." } }
  $go = Find-Control $Type::Button '^(Install|Next)'
  Press $go
  $said = Wait-Control $Type::Text 'Choose at least one app' 15
  if (-not $said) { throw 'With no app ticked the installer said nothing.' }
  Take-Picture 'apps-2-nothing-ticked'
  Press (Find-Control $Type::Button '^OK$')
  if (-not (Wait-Control $Type::CheckBox ('^' + [regex]::Escape($all[0].name) + '$') 10)) { throw 'After the message the page with the apps is gone.' }
  Write-Host 'ok  with no app ticked the installer asks for one and stays on the page'

  # "Select all" ticks every one again.
  Press (Find-Control $Type::Button '^Select all$')
  foreach ($app in $all) { if (-not (Is-Ticked (Box $app))) { throw "'Select all' left $($app.name) unticked." } }
  Write-Host 'ok  Select all and Clear all tick and untick every app'

  # Now the choice: only the apps named.
  foreach ($app in $all) { Set-Ticked (Box $app) ($Apps -contains $app.id) }
  Take-Picture 'apps-3-the-choice'
  Press (Find-Control $Type::Button '^(Install|Next)')

  # The installation runs; the last page offers to start the suite, which is declined here.
  $finish = $null
  for ($i = 0; $i -lt 300 -and -not $finish -and -not $script:running.HasExited; $i++) {
    $finish = Wait-Control $Type::Button '^Finish$' 2
    if (-not $finish) {
      # an installer that waits on its progress page when it is done has a Next button to press
      $next = Find-Control $Type::Button '^Next'
      if ($next -and $next.Current.IsEnabled -and -not (Find-Control $Type::CheckBox ('^' + [regex]::Escape($all[0].name) + '$'))) { Press $next }
    }
  }
  if (-not $finish) { throw 'The installation did not come to its last page.' }
  $run = Find-Control $Type::CheckBox '^Run '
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
