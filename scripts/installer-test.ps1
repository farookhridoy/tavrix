# Installs over the published version and checks what the installer does, on a throw-away Windows machine (CI) only.
#   pwsh scripts/installer-test.ps1 -New release\Tavrix-1.12.1-x64.exe -Old Tavrix-1.12.0-x64.exe -Version 1.12.1
param([Parameter(Mandatory)][string]$New, [Parameter(Mandatory)][string]$Old, [Parameter(Mandatory)][string]$Version)
$ErrorActionPreference = 'Stop'
$dir = "$env:LOCALAPPDATA\Programs\Tavrix"
$exe = "$dir\Tavrix.exe"
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
$data = "$env:APPDATA\tavrix\keep-me.txt"
function Run([string]$file, [string[]]$arguments) {
  $p = Start-Process -FilePath $file -ArgumentList $arguments -PassThru
  if (-not $p.WaitForExit(120000)) { $p.Kill(); throw "$file did not finish within 2 minutes" }
  if ($p.ExitCode -ne 0) { throw "$file failed with exit code $($p.ExitCode)" }
}
# Every program started since $since by the installer, the uninstaller or anything they started.
function Started([datetime]$since) {
  Get-WinEvent -FilterHashtable @{ LogName = 'Security'; Id = 4688; StartTime = $since } | Sort-Object RecordId | ForEach-Object {
    $d = @{}; ([xml]$_.ToXml()).Event.EventData.Data | ForEach-Object { $d[$_.Name] = $_.'#text' }
    if ($d.ParentProcessName -match 'Tavrix-[\d.]+-x64\.exe$|uninstall|\\Un_\w\.exe$|\\ns\w+\.tmp') { "$(Split-Path -Leaf $d.ParentProcessName) -> $($d.NewProcessName)" }
  }
}
function Check([string]$what, [datetime]$since, [string]$allowed = '^$') {
  Start-Sleep 2
  $all = @(Started $since)
  Write-Host "$what started: $(if ($all) { $all -join '; ' } else { 'nothing' })"
  $bad = @($all | Where-Object { $_ -notmatch $allowed })
  if ($bad) { throw "$what must not start other programs: $($bad -join '; ')" }
}
function Installed([string]$version) {
  if ((Get-Item $exe).VersionInfo.ProductVersion -notlike "$version*") { throw "Expected Tavrix $version, found $((Get-Item $exe).VersionInfo.ProductVersion)" }
  $e = @(Get-ItemProperty $key | Where-Object { $_.DisplayName -like 'Tavrix*' })
  if ($e.Count -ne 1 -or $e[0].DisplayVersion -ne $version -or -not $e[0].UninstallString) { throw "The list of installed apps is wrong: $($e | Out-String)" }
}
auditpol /set /subcategory:"{0CCE922B-69AE-11D9-BED3-505054503030}" /success:enable | Out-Null

# The published version first. This also proves that the recording works: it does start PowerShell.
$t = Get-Date; Run $Old '/S'; Start-Sleep 2
if (-not (@(Started $t) -match 'powershell')) { throw 'The recording of started programs does not work' }
New-Item -Force -ItemType File $data | Out-Null

Start-Process $exe; Start-Sleep 10
if (-not (Get-Process Tavrix -ErrorAction SilentlyContinue)) { throw 'The old version did not start' }
$t = Get-Date; Run $New '/S'
Check 'Updating while Tavrix is open' $t
if (Get-Process Tavrix -ErrorAction SilentlyContinue) { throw 'The old version is still running' }
Installed $Version
./scripts/smoke-test.ps1 -Exe $exe -ExpectPackaged

$t = Get-Date; Run $New '/S'
Check 'Installing the same version again' $t
Installed $Version

$other = Join-Path $env:RUNNER_TEMP 'Other\Tavrix'
Run $New '/S', "/D=$other"
if (Test-Path $exe) { throw 'Moving to another folder left the first copy behind' }
if (-not (Test-Path "$other\Tavrix.exe")) { throw 'Not installed in the other folder' }

$t = Get-Date
Start-Process "$other\Uninstall Tavrix.exe" '/S' | Out-Null
$end = (Get-Date).AddSeconds(60)
while ((Test-Path "$other\Tavrix.exe") -and (Get-Date) -lt $end) { Start-Sleep 1 }
if (Test-Path "$other\Tavrix.exe") { throw 'The uninstaller did not remove Tavrix' }
Check 'Uninstalling' $t '\\Un_\w\.exe$' # Windows uninstallers run from a copy of themselves
if (-not (Test-Path $data)) { throw 'Saved data was removed' }
Write-Host 'Installer test passed'
