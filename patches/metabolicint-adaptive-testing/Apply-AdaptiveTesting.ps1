$ErrorActionPreference = 'Stop'

# Apply-AdaptiveTesting.ps1
# Applies 0010-p9c-adaptive-testing.patch to the MetabolicInt repo.
# What it adds: the "Testing plan" card — the research findings turned into
# product. A glucose reading is requested only when it can change a decision
# (a possible low, a runaway high, model drift, or teaching the app your carb
# response), the monthly reading budget vs a 2/day habit is shown in rupees,
# and the tiered ladder (Observe / Confirm / Pulse / Intensive) carries the
# India cost math. The card footer states plainly that no camera can measure
# glucose and that cuffless phone BP is not diagnostic.
# Mounted on: dashboard (under the outlook card), /predict, and /glucose
# (right under the reading logger).

$patch = Join-Path $PSScriptRoot '0010-p9c-adaptive-testing.patch'

if (-not (Test-Path $patch)) {
    Write-Error "Patch file not found next to this script: $patch"
    exit 1
}

$pkg = Join-Path (Get-Location).Path 'package.json'
if (-not (Test-Path $pkg)) {
    Write-Error 'Run this from the repo root (the folder that has package.json).'
    exit 1
}

# This patch builds on P9-b: the today outlook must already be in place.
if (-not (Test-Path 'packages/engine/src/todayOutlook.ts')) {
    Write-Error @'
P9-b is missing: this patch builds on the Today Outlook card.
Apply 0009-p9b-today-outlook.patch first (Apply-TodayOutlook.ps1),
then run this script again.
'@
    exit 1
}

Write-Host 'Checking the patch against your working tree...'
git apply --check $patch
if ($LASTEXITCODE -ne 0) {
    Write-Error 'Patch did not apply cleanly. Commit or stash local changes first (and make sure 0009 is applied, not half-applied).'
    exit 1
}

git apply --verbose $patch
if ($LASTEXITCODE -ne 0) {
    Write-Error 'git apply failed.'
    exit 1
}

Write-Host ''
Write-Host 'Applied. No new npm dependencies. No database migration.'
Write-Host 'Files touched (4 new, 5 modified):'
Write-Host '  NEW  packages/engine/src/testingStrategy.ts (decision engine + ladder + budget)'
Write-Host '  NEW  packages/engine/src/testingStrategy.test.ts (39 tests)'
Write-Host '  NEW  apps/web/src/components/dashboard/TestingPlanCard.tsx (the card)'
Write-Host '  NEW  apps/web/src/lib/__tests__/testingPlanCopy.test.ts (6 copy-discipline tests)'
Write-Host '  MOD  apps/web/src/app/api/today-outlook/route.ts (+ meds, readings, HbA1c, month)'
Write-Host '  MOD  apps/web/src/app/dashboard/page.tsx (card under the outlook card)'
Write-Host '  MOD  apps/web/src/app/predict/page.tsx (card under the outlook card)'
Write-Host '  MOD  apps/web/src/app/glucose/page.tsx (card under the reading logger)'
Write-Host '  MOD  packages/engine/src/index.ts (export)'
Write-Host ''
Write-Host 'Verify the same way the commit gate does:'
Write-Host '  npm test      # 689 tests (45 new), was 644 after P9-b'
Write-Host '  npm run build'
Write-Host '  npm run dev   -> login -> dashboard / predict / glucose'
Write-Host ''
Write-Host 'To undo:  git checkout -- .  and delete the 4 new files listed above.'
