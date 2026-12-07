$ErrorActionPreference = 'Stop'

# Apply-TodayOutlook.ps1
# Applies 0009-p9b-today-outlook.patch to the MetabolicInt repo.
# What it adds: "Today's glucose outlook" prediction card on the dashboard
# and on /predict (meals + walks + exercise + sleep + latest reading ->
# an expected glucose RANGE for the rest of the day, with drivers, a
# suggested check moment and a "+15 min walk" what-if).
# It also fixes 5 pre-existing errors that blocked tsc / next build on main.

$patch = Join-Path $PSScriptRoot '0009-p9b-today-outlook.patch'

if (-not (Test-Path $patch)) {
    Write-Error "Patch file not found next to this script: $patch"
    exit 1
}

$pkg = Join-Path (Get-Location).Path 'package.json'
if (-not (Test-Path $pkg)) {
    Write-Error 'Run this from the repo root (the folder that has package.json).'
    exit 1
}

Write-Host 'Checking the patch against your working tree...'
git apply --check $patch
if ($LASTEXITCODE -ne 0) {
    Write-Error 'Patch did not apply cleanly. Commit or stash local changes first.'
    exit 1
}

git apply --verbose $patch
if ($LASTEXITCODE -ne 0) {
    Write-Error 'git apply failed.'
    exit 1
}

Write-Host ''
Write-Host 'Applied. No new npm dependencies are needed.'
Write-Host 'Files touched (4 new, 6 modified):'
Write-Host '  NEW  packages/engine/src/todayOutlook.ts'
Write-Host '  NEW  packages/engine/src/todayOutlook.test.ts (11 tests)'
Write-Host '  NEW  apps/web/src/app/api/today-outlook/route.ts'
Write-Host '  NEW  apps/web/src/components/dashboard/TodayOutlookCard.tsx'
Write-Host '  MOD  apps/web/src/app/dashboard/page.tsx (card under QuickAdd)'
Write-Host '  MOD  apps/web/src/app/predict/page.tsx (card at the top)'
Write-Host '  MOD  packages/engine/src/index.ts (export)'
Write-Host '  FIX  apps/web/src/app/api/intelligence/route.ts (fiberG type)'
Write-Host '  FIX  apps/web/src/app/api/intelligence/survey/route.ts (type + route export)'
Write-Host '  FIX  apps/web/src/components/dashboard/IntelligenceSection.tsx (lint)'
Write-Host ''
Write-Host 'Verify the same way the commit gate does:'
Write-Host '  npm test'
Write-Host '  npm run build'
Write-Host '  npm run dev   -> login -> dashboard or /predict'
Write-Host ''
Write-Host 'To undo:  git checkout -- .  and delete the 4 new files listed above.'
