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
$failure = 'inspect'
$diagnosticPath = Join-Path $PSScriptRoot 'ci-compact-error.log'
$scriptPath = Join-Path $env:TEMP ('ci-compact-' + [guid]::NewGuid().ToString('N') + '.txt')
try {
  $before = (Get-Item -LiteralPath $vhdx).Length
  # WSL can still hold the VHDX briefly after wsl --terminate returns.
  $failure = 'busy'
  $deadline = [Diagnostics.Stopwatch]::StartNew()
  while ($true) {
    try {
      $probe = [IO.File]::Open($vhdx, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)
      $probe.Dispose()
      break
    }
    catch [IO.IOException] {
      if (($_.Exception.HResult -band 0xffff) -notin 32, 33 -or $deadline.Elapsed.TotalSeconds -ge 30) { throw }
      Start-Sleep -Milliseconds 500
    }
  }

  $failure = 'script'
  # DiskPart /s reads an ANSI script without a byte order mark.
  $encoding = [Text.Encoding]::GetEncoding([Text.Encoding]::Default.CodePage,
    [Text.EncoderFallback]::ExceptionFallback, [Text.DecoderFallback]::ExceptionFallback)
  $commands = @(
    ('select vdisk file="' + $vhdx + '"')
    'compact vdisk'
    ''
  ) -join "`r`n"
  [IO.File]::WriteAllBytes($scriptPath, $encoding.GetBytes($commands))

  $diskpart = Join-Path $env:SystemRoot 'System32\diskpart.exe'
  $failure = 'diskpart'
  $output = & $diskpart /s $scriptPath | Out-String
  if ($LASTEXITCODE -ne 0) { throw "DiskPart exit code $LASTEXITCODE`n$output" }

  $failure = 'inspect'
  $after = (Get-Item -LiteralPath $vhdx).Length
  $failure = ''
}
catch {
  $detail = $_.Exception.Message
  $detail.Substring(0, [Math]::Min(4096, $detail.Length)) |
    Set-Content -LiteralPath $diagnosticPath -Encoding UTF8 -ErrorAction SilentlyContinue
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
  errorCode   = $failure
  error       = if ($failure -eq 'busy') { 'The WSL disk is still in use.' } elseif ($failure) { 'Windows could not compact the WSL disk.' } else { '' }
}
$tmpResult = "$resultPath.$($req.requestId).tmp"
$result | ConvertTo-Json -Compress | Set-Content -LiteralPath $tmpResult -Encoding UTF8
Move-Item -LiteralPath $tmpResult -Destination $resultPath -Force
exit $result.exitCode
