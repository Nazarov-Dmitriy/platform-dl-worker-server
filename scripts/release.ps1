param([switch]$Push)

$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)

git fetch origin --tags
if ($LASTEXITCODE -ne 0) { throw "Не удалось получить теги с origin." }

$latest = git tag -l "worker-v*" |
    ForEach-Object {
        if ($_ -match "^worker-v(\d+)\.(\d+)\.(\d+)$") {
            [pscustomobject]@{
                Name  = $_
                Major = [int]$Matches[1]
                Minor = [int]$Matches[2]
                Patch = [int]$Matches[3]
            }
        }
    } |
    Sort-Object Major, Minor, Patch |
    Select-Object -Last 1

if ($latest) {
    $next = "worker-v$($latest.Major).$($latest.Minor).$($latest.Patch + 1)"
    $current = $latest.Name
} else {
    $next = "worker-v0.1.0"
    $current = "нет"
}

$branch = (git rev-parse --abbrev-ref HEAD).Trim()
$head = (git log -1 --format="%h %s").Trim()
$dirty = git status --porcelain --untracked-files=normal
$since = if ($latest) { git log --oneline "$($latest.Name)..HEAD" } else { git log --oneline }

Write-Host "Ветка:     $branch"
Write-Host "Коммит:    $head"
Write-Host "Сейчас:    $current"
Write-Host "Следующий: $next"
if ($since) {
    Write-Host "Новые коммиты:"
    $since | ForEach-Object { Write-Host "  $_" }
} else {
    Write-Host "Новых коммитов после последнего тега нет."
}

if (-not $Push) {
    Write-Host ""
    Write-Host "Это просмотр. Чтобы выпустить: .\scripts\release.ps1 -Push"
    exit 0
}

if ($branch -ne "main") { throw "Выпуск только с main, сейчас $branch." }
if ($dirty) { throw "Рабочее дерево не чистое. Сначала закоммитьте или уберите изменения." }
if (-not $since) { throw "Нечего выпускать: HEAD совпадает с последним тегом." }
if (git tag -l $next) { throw "Тег $next уже существует." }

git tag -a $next -m "Release $next"
if ($LASTEXITCODE -ne 0) { throw "Не удалось создать тег $next." }

git push origin HEAD
if ($LASTEXITCODE -ne 0) { throw "Не удалось отправить ветку на origin." }

git push origin "refs/tags/$next"
if ($LASTEXITCODE -ne 0) { throw "Не удалось отправить тег $next." }

Write-Host "Выпущен $next. GitHub соберёт пакет и опубликует Release."
