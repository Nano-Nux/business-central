param(
  [ValidateSet('apk', 'appbundle', 'ios')][string]$Target = 'apk',
  [switch]$Release
)
$ErrorActionPreference = 'Stop'
$mobileRoot = Split-Path -Parent $PSScriptRoot
$portalRoot = Join-Path (Split-Path -Parent $mobileRoot) 'business-central-portal'
Push-Location $portalRoot
try {
  if (-not (Test-Path -LiteralPath 'node_modules')) {
    npm ci
    if ($LASTEXITCODE -ne 0) { throw 'Portal dependency installation failed.' }
  }
  npm run build:mobile
  if ($LASTEXITCODE -ne 0) { throw 'Portal mobile bundle build failed.' }
} finally { Pop-Location }
$envPath = Join-Path $mobileRoot '.env'
if (-not (Test-Path -LiteralPath $envPath)) {
  Copy-Item -LiteralPath (Join-Path $mobileRoot '.env.example') -Destination $envPath
}
$configuration = [IO.File]::ReadAllText($envPath)
if ($configuration -match '(?m)^APPLICATION_NETWORK_ENVIRONMENT=.*$') {
  $configuration = $configuration -replace '(?m)^APPLICATION_NETWORK_ENVIRONMENT=.*$', 'APPLICATION_NETWORK_ENVIRONMENT=FULLY_OFFLINE'
} else { $configuration = "APPLICATION_NETWORK_ENVIRONMENT=FULLY_OFFLINE`n" + $configuration }
[IO.File]::WriteAllText($envPath, $configuration)
Push-Location $mobileRoot
try {
  flutter pub get
  if ($LASTEXITCODE -ne 0) { throw 'Flutter dependency installation failed.' }
  $buildMode = if ($Release) { '--release' } else { '--debug' }
  flutter build $Target $buildMode --no-pub
  if ($LASTEXITCODE -ne 0) { throw 'Offline mobile build failed.' }
} finally { Pop-Location }
