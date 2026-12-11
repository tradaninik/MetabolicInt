import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';

// S-1 - AppShell wiring scan.
//
// Regresion guard for the bug where /my-foods rendered without the sidebar,
// mobile nav and medical-disclaimer footer because the page never wrapped
// itself in AppShell (pre-existing since the page was created, only noticed
// in production). Every authed page must render AppShell - either in the page
// itself or in an ancestor layout (the admin pages are covered by
// admin/layout.tsx). Public pages are allowlisted.

const WEB_ROOT = join(__dirname, '..', '..', '..', 'src', 'app');

const PUBLIC_PAGES = new Set([
  'page.tsx', // marketing/landing at /
  join('login', 'page.tsx'),
  join('onboarding', 'page.tsx'),
  join('install', 'page.tsx'), // P5-a - reachable pre-login so the app can be installed first
  join('offline', 'page.tsx'), // P5-b - static offline fallback, must work with no session
]);

function listPages(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listPages(full));
    else if (entry.name === 'page.tsx') out.push(full);
  }
  return out;
}

/** Does this directory chain (page dir and every ancestor up to app/) hold a
 *  layout that renders AppShell? The admin pages rely on this. */
function ancestorLayoutUsesAppShell(pagePath: string): boolean {
  let dir = dirname(pagePath);
  for (;;) {
    const layoutPath = join(dir, 'layout.tsx');
    if (existsSync(layoutPath) && /AppShell/.test(readFileSync(layoutPath, 'utf8'))) {
      return true;
    }
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
    // Stop at the app root - the root layout is Providers, not AppShell.
    if (relative(WEB_ROOT, dir).startsWith('..')) return false;
  }
}

describe('AppShell wiring (S-1): every authed page renders the app shell', () => {
  it('app directory exists (guard against a moved tree)', () => {
    expect(existsSync(WEB_ROOT)).toBe(true);
  });

  it('every non-public page imports/renders AppShell itself or via an ancestor layout', () => {
    expect(listPages(WEB_ROOT).length, 'found no pages - test is broken, not the app').toBeGreaterThan(10);
    const offenders: string[] = [];
    for (const page of listPages(WEB_ROOT)) {
      const rel = relative(WEB_ROOT, page);
      if (PUBLIC_PAGES.has(rel)) continue;
      const source = readFileSync(page, 'utf8');
      const pageUsesShell = /AppShell/.test(source);
      if (!pageUsesShell && !ancestorLayoutUsesAppShell(page)) {
        offenders.push(rel);
      }
    }
    expect(
      offenders,
      `pages missing AppShell (add the wrap, or extend PUBLIC_PAGES only if the page is truly public):\n${offenders.join('\n')}`,
    ).toEqual([]);
  });

  it('public allowlist entries still exist (keep the allowlist honest)', () => {
    for (const rel of PUBLIC_PAGES) {
      expect(existsSync(join(WEB_ROOT, rel)), `${rel} is allowlisted but does not exist`).toBe(true);
    }
  });
});

// S-2 - logout reachability.
//
// Regression guard for the bug where the desktop sidebar grew to 18 nav
// items while the aside stayed h-screen with no internal scroll: the email +
// "Sign out" block at the bottom of the sidebar slid below the fold on
// ordinary laptop viewports, so from the user's point of view logout had
// "been removed" - it was there, just unreachable. The nav must scroll
// internally (min-h-0 + overflow-y-auto) so the account block stays pinned
// and visible, and Settings must carry a conventional Log out button that
// depends on neither viewport height nor nav length.
describe('Logout reachability (S-2): sign out is visible on every screen size', () => {
  const COMPONENTS = join(__dirname, '..', '..', '..', 'src', 'components');

  it('sidebar nav scrolls internally, so the account block can never be pushed off-screen', () => {
    const shell = readFileSync(join(COMPONENTS, 'AppShell.tsx'), 'utf8');
    expect(shell, 'the aside is h-screen flex-col; without min-h-0 the nav refuses to shrink').toContain(
      'min-h-0',
    );
    expect(shell, 'without overflow-y-auto a long nav pushes Sign out below the fold').toContain(
      'overflow-y-auto',
    );
  });

  it('AppShell keeps its three signOut actions (sidebar, mobile top bar, More sheet)', () => {
    const shell = readFileSync(join(COMPONENTS, 'AppShell.tsx'), 'utf8');
    const count = shell.match(/signOut\(\{ callbackUrl: '\/' \}\)/g)?.length ?? 0;
    expect(count, 'a signOut surface was lost - logout must stay reachable on desktop AND mobile').toBeGreaterThanOrEqual(3);
  });

  it('Settings page carries a Log out button (the guaranteed spot)', () => {
    const settings = readFileSync(join(WEB_ROOT, 'settings', 'page.tsx'), 'utf8');
    expect(settings).toContain("signOut({ callbackUrl: '/' })");
    expect(settings).toContain('Log out');
    expect(settings).toContain('min-h-[44px]');
  });
});
