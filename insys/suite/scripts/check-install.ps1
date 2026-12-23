# Windows: installs the suite the way a person does (the installer, without its questions), and
# checks what the installer is there for: the program, one Start menu shortcut for each app with
# the app's own icon, and the file types. Then, with -Remove, takes it off again and checks that
# nothing of that is left. Run from insys/suite after `npm run dist:win`.
param([switch]$Remove)
$ErrorActionPreference = 'Stop'

$menu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\InSys Suite'
$apps = Get-Content (Join-Path $PSScriptRoot '..\apps\apps.json') -Raw | ConvertFrom-Json
$shell = New-Object -ComObject WScript.Shell

if (-not $Remove) {
  $setup = Get-ChildItem -Path (Join-Path $PSScriptRoot '..\dist') -Filter 'InSys-Suite-*-win-x64.exe' | Select-Object -First 1
  if (-not $setup) { throw 'There is no installer in dist.' }
  $run = Start-Process -FilePath $setup.FullName -ArgumentList '/S', '/currentuser' -Wait -PassThru
  if ($run.ExitCode -ne 0) { throw "The installer ended with code $($run.ExitCode)." }

  $main = Join-Path $menu 'InSys Suite.lnk'
  if (-not (Test-Path $main)) { throw "The suite's own Start menu shortcut is missing ($main)." }
  $exe = $shell.CreateShortcut($main).TargetPath
  if (-not (Test-Path $exe)) { throw "The Start menu shortcut points at a program that is not there: $exe" }

  foreach ($app in $apps) {
    $link = Join-Path $menu "$($app.name).lnk"
    if (-not (Test-Path $link)) { throw "No Start menu shortcut for $($app.name)." }
    $s = $shell.CreateShortcut($link)
    if ($s.TargetPath -ne $exe) { throw "$($app.name): the shortcut starts $($s.TargetPath), not the suite's program." }
    if ($s.Arguments -ne "--insys-app=$($app.id)") { throw "$($app.name): the shortcut passes '$($s.Arguments)'." }
    $icon = ($s.IconLocation -split ',')[0]
    if (-not (Test-Path $icon)) { throw "$($app.name): the shortcut's icon is not there: $icon" }
    if ((Split-Path $icon -Leaf) -ne "$($app.id).ico") { throw "$($app.name): the shortcut carries the icon $icon." }
    foreach ($type in $app.types) {
      # the type is kept under the suite's own name and opens with the installed program
      $command = (Get-Item "Registry::HKEY_CURRENT_USER\Software\Classes\$($type.winClass)\shell\open\command" -ErrorAction SilentlyContinue)
      if (-not $command) { throw "$($app.name): the file type $($type.winClass) is not registered." }
      if (-not "$($command.GetValue(''))".StartsWith($exe)) { throw "$($app.name): $($type.winClass) opens with '$($command.GetValue(''))'." }
      foreach ($ext in $type.ext) {
        $key = Get-Item "Registry::HKEY_CURRENT_USER\Software\Classes\.$ext\OpenWithProgids" -ErrorAction SilentlyContinue
        if (-not $key -or ($key.GetValueNames() -notcontains $type.winClass)) { throw "$($app.name): .$ext files are not offered the suite." }
      }
    }
    Write-Host "ok  $($app.name): shortcut, icon, $($app.opens.Count) file type(s)"
  }
  foreach ($must in @('resources\app.asar', 'resources\reader\lib\mpxj.jar', 'resources\reader\runtime\bin\java.exe')) {
    if (-not (Test-Path (Join-Path (Split-Path $exe) $must))) { throw "The installed suite lacks $must." }
  }
  if ($env:GITHUB_ENV) { Add-Content -Path $env:GITHUB_ENV -Value "INSYS_SUITE_INSTALLED=$exe" }
  Write-Host "Installed: $exe"
} else {
  $main = Join-Path $menu 'InSys Suite.lnk'
  $exe = $shell.CreateShortcut($main).TargetPath
  $dir = Split-Path $exe
  $uninstall = Get-ChildItem -Path $dir -Filter 'Uninstall*.exe' | Select-Object -First 1
  if (-not $uninstall) { throw "There is no uninstaller in $dir." }
  # the uninstaller hands over to a copy of itself and returns at once; wait for what it removes
  Start-Process -FilePath $uninstall.FullName -ArgumentList '/S' -Wait
  $left = $null
  for ($i = 0; $i -lt 60; $i++) {
    $left = @()
    if (Test-Path $exe) { $left += $exe }
    foreach ($app in $apps) { $link = Join-Path $menu "$($app.name).lnk"; if (Test-Path $link) { $left += $link } }
    if (Test-Path $main) { $left += $main }
    if ($left.Count -eq 0) { break }
    Start-Sleep -Seconds 2
  }
  if ($left.Count -ne 0) { throw "Still there after uninstalling: $($left -join ', ')" }
  if (Test-Path $menu) { throw "The Start menu folder is still there: $menu" }
  Write-Host 'Uninstalled: the program and every shortcut are gone.'
}
