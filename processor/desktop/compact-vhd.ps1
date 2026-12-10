param(
  [string]$Request = ''
)
# This scheduled task runs after the app has trimmed and stopped the WSL distro.
$ErrorActionPreference = 'Stop'
if (-not $Request) {
  $Request = Join-Path $PSScriptRoot 'ci-compact-request.json'
}
$req = Get-Content -Raw -Encoding UTF8 -LiteralPath $Request | ConvertFrom-Json
$vhdx = [string]$req.vhdx
$resultPath = [string]$req.resultPath
if (-not $resultPath -or -not $req.requestId) { throw 'Invalid compaction request.' }

$before = 0L
$after = 0L
$failure = ''
$scriptPath = Join-Path $env:TEMP ('ci-compact-' + [guid]::NewGuid().ToString('N') + '.txt')
try {
  $before = (Get-Item -LiteralPath $vhdx).Length
  @(
    ('select vdisk file="' + $vhdx + '"')
    'compact vdisk'
  ) | Set-Content -LiteralPath $scriptPath -Encoding Unicode

  $diskpart = Join-Path $env:SystemRoot 'System32\diskpart.exe'
  $output = & $diskpart /s $scriptPath | Out-String
  if ($LASTEXITCODE -ne 0) { throw $output.Trim() }

  $after = (Get-Item -LiteralPath $vhdx).Length
}
catch {
  $failure = $_.Exception.Message
}
finally {
  Remove-Item -LiteralPath $scriptPath -Force -ErrorAction SilentlyContinue
}

$result = [ordered]@{
  requestId   = [string]$req.requestId
  exitCode    = [int][bool]$failure
  compacted   = -not $failure
  beforeBytes = $before
  afterBytes  = $after
  error       = $failure
}
$tmpResult = "$resultPath.$($req.requestId).tmp"
$result | ConvertTo-Json -Compress | Set-Content -LiteralPath $tmpResult -Encoding UTF8
Move-Item -LiteralPath $tmpResult -Destination $resultPath -Force
exit $result.exitCode
