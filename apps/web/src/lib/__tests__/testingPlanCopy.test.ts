// P9-c copy discipline: the adaptive-testing surfaces must keep the same
// guardrails the disclaimer system enforces everywhere else — and must state
// the two research findings the whole feature leans on:
//   1. no camera can measure glucose (FDA has warned about this);
//   2. cuffless phone BP is not diagnostic (AHA).
// Style mirrors disclaimer.test.ts: read the source, assert the wiring.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

describe('testing plan copy discipline', () => {
  it('the card renders both honesty constants in its footer', () => {
    const card = src('../../components/dashboard/TestingPlanCard.tsx');
    expect(card).toContain('NO_CAMERA_GLUCOSE_CLAIM');
    expect(card).toContain('CUFFLESS_BP_LIMIT');
    expect(card).toContain('ADAPTIVE_TESTING_PRINCIPLE');
    expect(card).toContain('not medical advice');
  });

  it('the card never calls the outlook a measurement or a prediction of truth', () => {
    const card = src('../../components/dashboard/TestingPlanCard.tsx');
    expect(card).not.toMatch(/measures your glucose/i);
    expect(card).not.toMatch(/accurate reading of your glucose/i);
    expect(card).not.toMatch(/\b(cure|guarantees?|reverses?)\b/i);
  });

  it('the decision engine is wired through the shared engine package', () => {
    const card = src('../../components/dashboard/TestingPlanCard.tsx');
    for (const fn of [
      'buildTodayOutlook',
      'deriveTestingDecision',
      'computeReadingBudget',
      'recommendTier',
      'TESTING_TIERS',
    ]) {
      expect(card).toContain(fn);
    }
  });

  it('the today-outlook route feeds the plan: meds, readings, hba1c, month', () => {
    const route = src('../../app/api/today-outlook/route.ts');
    expect(route).toContain('hypoRiskMeds');
    expect(route).toContain('monthCount');
    expect(route).toContain('recentLows');
    expect(route).toContain('hba1c');
    expect(route).toContain('daysInMonth');
    // owner-scoping stays session-based, never client-supplied
    expect(route).toMatch(/userId: session\.user\.id/);
  });

  it('the plan is mounted on dashboard, predict and glucose pages', () => {
    expect(src('../../app/dashboard/page.tsx')).toContain('<TestingPlanCard />');
    expect(src('../../app/predict/page.tsx')).toContain('<TestingPlanCard />');
    expect(src('../../app/glucose/page.tsx')).toContain('<TestingPlanCard />');
  });

  it('no surface anywhere in the app claims camera-based glucose', () => {
    const surfaces = [
      '../../components/dashboard/TestingPlanCard.tsx',
      '../../components/dashboard/TodayOutlookCard.tsx',
      '../../components/reports/PhotoMealLog.tsx',
      '../../components/QuickAdd.tsx',
    ];
    for (const rel of surfaces) {
      const text = src(rel);
      // positive claim pattern: <camera-ish word> ... <glucose-ish word> ... <measures>
      expect(
        text,
        `${rel} must not claim camera glucose measurement`,
      ).not.toMatch(
        /(scan|camera|photo|selfie|face)[^.\n]{0,60}(glucose|blood sugar)[^.\n]{0,40}(measur|detect|read out)/i,
      );
      expect(text, `${rel} must not claim camera glucose measurement`).not.toMatch(
        /(measur|detect)[^.\n]{0,30}(glucose|blood sugar)[^.\n]{0,40}(from (your )?(face|photo|camera|scan))/i,
      );
    }
  });
});
