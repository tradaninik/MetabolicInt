# Logout fix — MetabolicInt update (S-2)

## The bug: logout was never removed — it became unreachable

Nothing deleted the Sign out button. The desktop sidebar is a fixed
`h-screen` column, and the nav grew one phase at a time until it held
**18 links**. Brand block (~60px) + nav (~716px) + the account block with
your email and "Sign out" (~90px) needs about **884px** — but a typical
laptop viewport is 768–830px tall. The account block slid below the visible
edge, and because the sidebar is sticky and had no internal scroll, it could
never be scrolled back into view. On phones only a tiny gray "Sign out"
remained in the top bar and at the bottom of the More sheet.

Measured in this sandbox at a 1280×800 viewport: the sidebar needed ~826px
(vertical overflow — the bug), and after the fix the Sign out button sits at
y=740–784, fully inside the viewport with the nav scrolling internally.

## What the patch does (3 files, 0 new, no migration, no deps)

1. **`apps/web/src/components/AppShell.tsx`**
   - Sidebar nav gets `min-h-0` + `overflow-y-auto`: the nav scrolls
     internally, the account block stays pinned at the bottom of the sidebar,
     visible at every viewport height and every future nav length.
   - The sidebar "Sign out" becomes a real button: 44px touch target, full
     sidebar width, red on hover — no more low-contrast gray text.
   - Mobile top bar and More sheet logout are untouched (they already worked).

2. **`apps/web/src/app/settings/page.tsx`**
   - New **Account** card at the bottom of Settings — the conventional place
     people look: "Signed in as you@example.com. Logging out does not delete
     any of your data - you can sign back in anytime." with a prominent
     bordered red **Log out** button (44px target, works in dark mode).

3. **`apps/web/src/lib/__tests__/appshell-wiring.test.ts`**
   - 3 new regression tests: the sidebar nav must keep `min-h-0` +
     `overflow-y-auto`; AppShell must keep all three signOut surfaces
     (sidebar, mobile top bar, More sheet); Settings must keep a reachable
     Log out button. A future nav addition can never quietly hide logout
     again.

## Verified in this sandbox (fresh clone of `tradaninik/MetabolicInt` at `5898829`)

- Patch applies cleanly on pristine main (independent of 0009/0010 —
  it touches none of the same files).
- `tsc --noEmit` clean; **692 tests pass** (689 + 3 new); `npm run build` green.
- Live browser check on the production build at 1280×800, logged in as the
  seeded demo account:
  - dashboard: Sign out at y=740–784 inside the 800px viewport, nav scrolls
    internally (scrollHeight 676 > clientHeight 603 — the exact overflow that
    used to push the button off-screen, now contained);
  - /settings: Account card renders with the signed-in email, Log out button
    44px tall;
  - clicking Log out signs out and returns to `/`.

## Apply it

From the repo root (Windows PowerShell or any shell with git):

```
powershell -ExecutionPolicy Bypass -File .\Apply-LogoutFix.ps1
```

or directly:

```
git apply 0011-fix-web-logout-reachable.patch
```

Then:

```
npm test      # 692 passing
npm run build
git add -A
git commit -m "S-2: logout always reachable (sidebar scroll + Settings account card)"
git push      # Vercel rebuilds
```

To undo before committing: `git checkout -- .` (all three files are
tracked; nothing new to delete).

**PWA note:** if you use the installed phone app, after this deploys open it
once with connectivity so the service worker picks up the new bundle, then
check Settings → Account → Log out.
