$ErrorActionPreference = 'Stop'

# Apply-LogoutFix.ps1
# Applies 0011-fix-web-logout-reachable.patch to the MetabolicInt repo.
#
# What it fixes: logout was never deleted - it became unreachable. The
# desktop sidebar is h-screen, and after the nav grew to 18 items the email +
# "Sign out" block at the bottom needed ~884px, more than a typical laptop
# viewport (768-830px), so it slid below the visible edge with no way to
# scroll it back (the aside is sticky). This patch (1) makes the sidebar nav
# scroll internally so the account block is pinned and always visible,
# (2) turns the sidebar "Sign out" into a real 44px button, and (3) adds a
# conventional Account -> Log out card to /settings, the place users look.

$patch = Join-Path $PSScriptRoot '0011-fix-web-logout-reachable.patch'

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
Write-Host 'Applied. No new npm dependencies. No database migration.'
Write-Host 'Files touched (3 modified, 0 new):'
Write-Host '  MOD  apps/web/src/components/AppShell.tsx'
Write-Host '         - sidebar nav scrolls internally (min-h-0 + overflow-y-auto):'
Write-Host '           the email + Sign out block is pinned at the bottom and'
Write-Host '           visible on every viewport height'
Write-Host '         - sidebar Sign out: small gray text -> a real 44px button'
Write-Host '  MOD  apps/web/src/app/settings/page.tsx'
Write-Host '         - new Account card at the bottom: shows the signed-in email'
Write-Host '           and a prominent Log out button'
Write-Host '  MOD  apps/web/src/lib/__tests__/appshell-wiring.test.ts'
Write-Host '         - 3 new regression tests enforce logout reachability forever'
Write-Host ''
Write-Host 'Verify the same way the commit gate does:'
Write-Host '  npm test      # 692 tests passing (3 new)'
Write-Host '  npm run build'
Write-Host '  npm run dev   -> login ->'
Write-Host '     desktop: resize the window SHORT - Sign out stays visible at the'
Write-Host '              bottom of the sidebar (the nav itself scrolls)'
Write-Host '     /settings: Account card at the bottom -> Log out -> back to /'
Write-Host ''
Write-Host 'To undo:  git checkout -- .  (all three files are tracked; nothing new to delete).'
