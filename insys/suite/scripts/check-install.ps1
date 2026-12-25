# Windows: installs the suite the way a person does (the installer, without its questions), and
# checks what the installer is there for: the program, and for each app that was chosen its file,
# a Start menu shortcut with the app's own icon, and its file types; for each app that was left
# out, none of those. Then, with -Remove, takes the suite off again and checks that nothing of
# that is left. Run from insys/suite after `npm run dist:win`.
#
#   ./scripts/check-install.ps1                      every app (or what an earlier installation had)
#   ./scripts/check-install.ps1 -Apps sheets,writer  only these (the installer's /APPS= option)
#   ./scripts/check-install.ps1 -Apps all            every app, whatever was installed before
#   ./scripts/check-install.ps1 -Keep sheets,writer  no option given to the installer; it must keep
#                                                    the choice of the installation that is there
#   ./scripts/check-install.ps1 -Check sheets,writer does not run the installer: checks that what is
#                                                    installed now is exactly these apps (after
#                                                    click-installer.ps1 went through its window)
#   ./scripts/check-install.ps1 -Remove
param([string[]]$Apps = @(), [string[]]$Keep = @(), [string[]]$Check = @(), [switch]$Remove)
$ErrorActionPreference = 'Stop'

$menu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\InSys Suite'
$all = Get-Content (Join-Path $PSScriptRoot '..\apps\apps.json') -Raw | ConvertFrom-Json
$shell = New-Object -ComObject WScript.Shell
$classes = 'Registry::HKEY_CURRENT_USER\Software\Classes'

# What is left of one file type in the registry, as a list of findings (empty when nothing is).
function Find-Type($type) {
  $found = @()
  if (Test-Path "$classes\$($type.winClass)") { $found += "the type $($type.winClass)" }
  foreach ($ext in $type.ext) {
    $key = Get-Item "$classes\.$ext\OpenWithProgids" -ErrorAction SilentlyContinue
    if ($key -and ($key.GetValueNames() -contains $type.winClass)) { $found += ".$ext offers the suite" }
    $own = Get-Item "$classes\.$ext" -ErrorAction SilentlyContinue
    if ($own -and ($own.GetValue('') -eq $type.winClass)) { $found += ".$ext names the suite's type as its own" }
  }
  return $found
}

if (-not $Remove) {
  $setup = Get-ChildItem -Path (Join-Path $PSScriptRoot '..\dist') -Filter 'InSys-Suite-*-win-x64.exe' | Select-Object -First 1
  if (-not $setup) { throw 'There is no installer in dist.' }
  $arguments = @('/S', '/currentuser')
  $Apps = @($Apps | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
  $Keep = @($Keep | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
  $Check = @($Check | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
  if ($Apps.Count) { $arguments += "/APPS=$($Apps -join ',')" }
  if (-not $Check.Count) {
    $run = Start-Process -FilePath $setup.FullName -ArgumentList $arguments -Wait -PassThru
    if ($run.ExitCode -ne 0) { throw "The installer ended with code $($run.ExitCode)." }
  }

  # the apps that must be there now
  $chosen = if ($Check.Count) { $Check } elseif ($Apps.Count -and $Apps[0] -ne 'all') { $Apps } elseif ($Keep.Count) { $Keep } else { @($all | ForEach-Object { $_.id }) }
  foreach ($id in $chosen) { if (-not ($all | Where-Object { $_.id -eq $id })) { throw "'$id' is not an app of the suite." } }

  $main = Join-Path $menu 'InSys Suite.lnk'
  if (-not (Test-Path $main)) { throw "The suite's own Start menu shortcut is missing ($main)." }
  $exe = $shell.CreateShortcut($main).TargetPath
  if (-not (Test-Path $exe)) { throw "The Start menu shortcut points at a program that is not there: $exe" }
  $resources = Join-Path (Split-Path $exe) 'resources'

  foreach ($app in $all) {
    $link = Join-Path $menu "$($app.name).lnk"
    $file = Join-Path $resources "apps\$($app.id).asar"
    if ($chosen -contains $app.id) {
      if (-not (Test-Path $file)) { throw "$($app.name) was chosen but its file is not there: $file" }
      $hash = (Get-FileHash -Algorithm SHA256 $file).Hash.ToLower()
      if ($hash -ne $app.sha256) { throw "$($app.name): the installed file is not the one the suite was built with (SHA-256 $hash)." }
      if (-not (Test-Path $link)) { throw "No Start menu shortcut for $($app.name)." }
      $s = $shell.CreateShortcut($link)
      if ($s.TargetPath -ne $exe) { throw "$($app.name): the shortcut starts $($s.TargetPath), not the suite's program." }
      if ($s.Arguments -ne "--insys-app=$($app.id)") { throw "$($app.name): the shortcut passes '$($s.Arguments)'." }
      $icon = ($s.IconLocation -split ',')[0]
      if (-not (Test-Path $icon)) { throw "$($app.name): the shortcut's icon is not there: $icon" }
      if ((Split-Path $icon -Leaf) -ne "$($app.id).ico") { throw "$($app.name): the shortcut carries the icon $icon." }
      foreach ($type in $app.types) {
        # the type is kept under the suite's own name and opens with the installed program, whose
        # path is inside quotation marks (it has a space in it)
        $command = (Get-Item "$classes\$($type.winClass)\shell\open\command" -ErrorAction SilentlyContinue)
        if (-not $command) { throw "$($app.name): the file type $($type.winClass) is not registered." }
        $want = "`"$exe`" `"%1`""
        if ("$($command.GetValue(''))" -ne $want) { throw "$($app.name): $($type.winClass) opens with '$($command.GetValue(''))', not '$want'." }
        $typeIcon = (Get-Item "$classes\$($type.winClass)\DefaultIcon").GetValue('')
        if (-not (Test-Path $typeIcon)) { throw "$($app.name): the icon of $($type.winClass) is not there: $typeIcon" }
        foreach ($ext in $type.ext) {
          $key = Get-Item "$classes\.$ext\OpenWithProgids" -ErrorAction SilentlyContinue
          if (-not $key -or ($key.GetValueNames() -notcontains $type.winClass)) { throw "$($app.name): .$ext files are not offered the suite." }
        }
      }
      foreach ($extra in $app.extras) {
        if (-not (Test-Path (Join-Path $resources $extra))) { throw "$($app.name) was chosen but its folder '$extra' is not there." }
      }
      Write-Host "ok  $($app.name): file, shortcut, icon, $($app.opens.Count) file type(s)"
    } else {
      if (Test-Path $file) { throw "$($app.name) was left out but its file is there: $file" }
      if (Test-Path $link) { throw "$($app.name) was left out but has a Start menu shortcut." }
      foreach ($type in $app.types) {
        $found = @(Find-Type $type)
        if ($found.Count) { throw "$($app.name) was left out but the registry still has: $($found -join '; ')" }
      }
      foreach ($extra in $app.extras) {
        if (Test-Path (Join-Path $resources $extra)) { throw "$($app.name) was left out but its folder '$extra' is there." }
      }
      Write-Host "ok  $($app.name): left out (no file, no shortcut, no file type)"
    }
  }
  if (-not (Test-Path (Join-Path $resources 'app.asar'))) { throw 'The installed suite lacks resources\app.asar.' }
  if ($chosen -contains 'projects') {
    foreach ($must in @('reader\lib\mpxj.jar', 'reader\runtime\bin\java.exe')) {
      if (-not (Test-Path (Join-Path $resources $must))) { throw "The installed suite lacks resources\$must." }
    }
  }
  if ($env:GITHUB_ENV) { Add-Content -Path $env:GITHUB_ENV -Value "INSYS_SUITE_INSTALLED=$exe" }
  Write-Host "Installed: $exe ($($chosen.Count) of $($all.Count) apps)"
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
    foreach ($app in $all) {
      $link = Join-Path $menu "$($app.name).lnk"
      if (Test-Path $link) { $left += $link }
      foreach ($type in $app.types) { $left += @(Find-Type $type) }
    }
    if (Test-Path $main) { $left += $main }
    if ($left.Count -eq 0) { break }
    Start-Sleep -Seconds 2
  }
  if ($left.Count -ne 0) { throw "Still there after uninstalling: $($left -join ', ')" }
  if (Test-Path $menu) { throw "The Start menu folder is still there: $menu" }
  if (Test-Path $dir) { throw "The program's folder is still there: $dir" }
  Write-Host 'Uninstalled: the program, every shortcut and every file type are gone.'
}
