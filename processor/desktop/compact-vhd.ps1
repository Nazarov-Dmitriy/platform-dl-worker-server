param(
  [string]$Request = ''
)
# Runs elevated by the scheduled task "Worker-Processor-CompactVHD".
# Reads a request JSON (vhdx, distribution, resultPath), terminates the WSL
# distro, compacts the VHD with diskpart and writes result JSON.
# When -Request is omitted, the JSON is read from the script's own folder, so
# the scheduled task /tr stays short enough for schtasks' length limit.
$ErrorActionPreference = 'Stop'
$ResultPath = ''
if (-not $Request) {
  $Request = Join-Path $PSScriptRoot 'ci-compact-request.json'
}

function Write-Result([int]$ExitCode, [bool]$Compacted, [long]$Before, [long]$After, [string]$Output, [string]$Error) {
  $result = [ordered]@{
    exitCode    = $ExitCode
    compacted   = $Compacted
    beforeBytes = $Before
    afterBytes  = $After
    output      = $Output
    error       = $Error
  }
  $result | ConvertTo-Json -Compress | Out-File -LiteralPath $ResultPath -Encoding ascii -Force
}

try {
  if (-not (Test-Path -LiteralPath $Request -PathType Leaf)) {
    throw "Файл запроса не найден: $Request"
  }
  $req = Get-Content -Raw -LiteralPath $Request | ConvertFrom-Json
  $vhdx = [string]$req.vhdx
  $resultPath = [string]$req.resultPath
  $distribution = [string]$req.distribution

  if (-not $resultPath) { throw 'В запросе нет пути результата.' }
  $ResultPath = $resultPath

  if (-not (Test-Path -LiteralPath $vhdx -PathType Leaf)) {
    Write-Result 1 $false 0 0 '' "Файл диска не найден: $vhdx"
    exit 1
  }

  if ($distribution) {
    $wsl = Join-Path $env:SystemRoot 'System32\wsl.exe'
    if (Test-Path -LiteralPath $wsl) {
      & $wsl --terminate $distribution 2>$null | Out-Null
    }
    Start-Sleep -Seconds 2
  }

  $before = (Get-Item -LiteralPath $vhdx).Length

  $dp = Join-Path $env:TEMP ('ci-compact-' + [guid]::NewGuid().ToString('N') + '.txt')
  $vdisk = $vhdx.Replace('"', '\"')
  @(
    'select vdisk file="' + $vdisk + '"',
    'attach vdisk readonly',
    'compact vdisk',
    'detach vdisk'
  ) | Out-File -LiteralPath $dp -Encoding ascii -Force

  $diskpart = Join-Path $env:SystemRoot 'System32\diskpart.exe'
  $raw = (& $diskpart /s $dp 2>&1 | Out-String)
  $code = $LASTEXITCODE
  Remove-Item -LiteralPath $dp -Force -ErrorAction SilentlyContinue

  $after = 0
  if (Test-Path -LiteralPath $vhdx -PathType Leaf) { $after = (Get-Item -LiteralPath $vhdx).Length }
  $compacted = ($raw -match 'successfully compacted the virtual disk file')

  if ($code -ne 0 -and -not $compacted) {
    Write-Result 1 $compacted $before $after '' ($raw.Trim())
    exit 1
  }
  Write-Result 0 $compacted $before $after $raw ''
  exit 0
}
catch {
  $msg = $_.Exception.Message
  if ($ResultPath) { Write-Result 1 $false 0 0 '' $msg }
  Write-Output $msg
  exit 1
}