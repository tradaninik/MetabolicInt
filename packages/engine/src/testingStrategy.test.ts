// Unit tests for the adaptive testing strategy (P9-c):
//   deriveTestingDecision — "test only when it changes a decision"
//   computeReadingBudget   — vs the classic 2/day habit, ₹ math
//   recommendTier / TESTING_TIERS — the tiered stack + India cost figures
//   claim policy constants — the no-camera-glucose guardrail
import { describe, expect, it } from 'vitest';
import {
  ADAPTIVE_TESTING_PRINCIPLE,
  CUFFLESS_BP_LIMIT,
  NO_CAMERA_GLUCOSE_CLAIM,
  TESTING_TIERS,
  computeReadingBudget,
  deriveTestingDecision,
  hypoRiskMeds,
  recommendTier,
  type TestingReadingsContext,
  type TestingStrategyInput,
} from './testingStrategy';
import type { TodayOutlook } from './todayOutlook';
import { buildTodayOutlook, type OutlookMeal } from './todayOutlook';
import type { UserProfile } from './types';
import { priorSensitivity } from './prior';

const HOUR = 3_600_000;
const MIN = 60_000;

const now = Date.UTC(2026, 11, 7) + 9.5 * HOUR; // 07 Dec 2026, 14:30 IST-ish epoch anchor

const noMeds = { insulin: false, sulfonylurea: false };

function mkOutlook(over: Partial<TodayOutlook> = {}): TodayOutlook {
  return {
    points: [],
    current: null,
    next2h: { low: 105, high: 135 },
    peak: null,
    suggestCheckAt: null,
    meals: [
      {
        name: 'Lunch',
        at: now - 2 * HOUR,
        carbsG: 45,
        gi: 60,
        deltaMgDl: 40,
        timeToPeakMin: 75,
        countedActivityMin: 0,
      },
    ],
    activities: [],
    anchored: true,
    anchorOffsetMgDl: 0,
    confidence: 'medium',
    basis: 'test',
    baseline: 110,
    ...over,
  };
}

function mkReadings(over: Partial<TestingReadingsContext> = {}): TestingReadingsContext {
  return { today: [], monthCount: 8, recentLows: 0, ...over };
}

function mkInput(over: Partial<TestingStrategyInput> = {}): TestingStrategyInput {
  return {
    now,
    outlook: mkOutlook(),
    meds: noMeds,
    readings: mkReadings(),
    ...over,
  };
}

describe('deriveTestingDecision — urgent rules first', () => {
  it('a reading at/below 70 today → TEST_NOW, urgent, rule latest-low', () => {
    const d = deriveTestingDecision(
      mkInput({ readings: mkReadings({ today: [{ at: now - 30 * MIN, value: 62 }] }) }),
    );
    expect(d.action).toBe('TEST_NOW');
    expect(d.severity).toBe('urgent');
    expect(d.rule).toBe('latest-low');
    expect(d.changes).toMatch(/fast carbs/i);
    expect(d.reason).toContain('62');
  });

  it('the predicted band itself dips to/below 70 within 3 h → TEST_NOW urgent', () => {
    const dipAt = now + 60 * MIN;
    const d = deriveTestingDecision({
      ...mkInput(),
      outlook: mkOutlook({
        points: [
          { t: now, mid: 110, low: 100, high: 125 },
          { t: dipAt, mid: 82, low: 68, high: 96 },
          { t: now + 3 * HOUR, mid: 105, low: 95, high: 115 },
        ],
      }),
    });
    expect(d.action).toBe('TEST_NOW');
    expect(d.severity).toBe('urgent');
    expect(d.rule).toBe('band-dip-low');
    expect(d.at).toBe(dipAt);
    expect(d.reason).toContain('68');
  });

  it('band brushes the caution zone + insulin → TEST_AT 15 min before the dip', () => {
    const dipAt = now + 90 * MIN;
    const d = deriveTestingDecision({
      ...mkInput({ meds: { insulin: true, sulfonylurea: false } }),
      outlook: mkOutlook({
        points: [
          { t: now, mid: 110, low: 100, high: 125 },
          { t: dipAt, mid: 90, low: 76, high: 105 },
        ],
      }),
    });
    expect(d.action).toBe('TEST_AT');
    expect(d.severity).toBe('attention');
    expect(d.rule).toBe('band-dip-caution');
    expect(d.at).toBe(dipAt - 15 * MIN);
    expect(d.reason).toMatch(/medicines that can drop glucose/i);
  });

  it('band brushes the caution zone with no meds and no recent lows → not a caution', () => {
    const d = deriveTestingDecision({
      ...mkInput(),
      outlook: mkOutlook({
        points: [
          { t: now, mid: 110, low: 100, high: 125 },
          { t: now + 90 * MIN, mid: 90, low: 77, high: 105 },
        ],
      }),
    });
    expect(d.rule).not.toBe('band-dip-caution');
  });

  it('recent lows alone justify the caution even without insulin/SU meds', () => {
    const d = deriveTestingDecision({
      ...mkInput({ readings: mkReadings({ recentLows: 2 }) }),
      outlook: mkOutlook({
        points: [
          { t: now, mid: 110, low: 100, high: 125 },
          { t: now + 90 * MIN, mid: 90, low: 76, high: 105 },
        ],
      }),
    });
    expect(d.rule).toBe('band-dip-caution');
    expect(d.reason).toMatch(/lows in the last two weeks/i);
  });

  it('a latest reading ≥ 180 → VERIFY_TREND, next check 15 min later', () => {
    const d = deriveTestingDecision(
      mkInput({ readings: mkReadings({ today: [{ at: now - 40 * MIN, value: 212 }] }) }),
    );
    expect(d.action).toBe('VERIFY_TREND');
    expect(d.rule).toBe('latest-high');
    // the 15-min recheck window already elapsed, so "now" is the answer
    expect(d.at).toBe(now);
    expect(d.reason).toMatch(/doctor/i);
  });

  it('big anchor offset → drift, TEST_NOW attention', () => {
    const d = deriveTestingDecision(
      mkInput({ outlook: mkOutlook({ anchored: true, anchorOffsetMgDl: 55 }) }),
    );
    expect(d.action).toBe('TEST_NOW');
    expect(d.severity).toBe('attention');
    expect(d.rule).toBe('drift');
    expect(d.reason).toContain('55');
  });
});

describe('deriveTestingDecision — the learning and steady rules', () => {
  it('no readings today + a checkable peak + prior sensitivity → TEST_AT the peak (rule learn)', () => {
    const peakAt = now + 45 * MIN;
    const d = deriveTestingDecision(
      mkInput({ outlook: mkOutlook({ suggestCheckAt: peakAt, confidence: 'medium' }) }),
    );
    expect(d.action).toBe('TEST_AT');
    expect(d.at).toBe(peakAt);
    expect(d.rule).toBe('learn');
    expect(d.changes).toMatch(/sensitivity/i);
    expect(d.severity).toBe('info');
  });

  it('learning is suppressed once confidence is high', () => {
    const d = deriveTestingDecision(
      mkInput({ outlook: mkOutlook({ suggestCheckAt: now + 45 * MIN, confidence: 'high' }) }),
    );
    expect(d.rule).not.toBe('learn');
  });

  it('learning is suppressed when a reading already exists today', () => {
    const d = deriveTestingDecision({
      ...mkInput({ outlook: mkOutlook({ suggestCheckAt: now + 45 * MIN }) }),
      readings: mkReadings({ today: [{ at: now - HOUR, value: 112 }] }),
    });
    expect(d.rule).not.toBe('learn');
  });

  it('steady state → NO_TEST with the band named and the reading placed inside it', () => {
    const d = deriveTestingDecision({
      ...mkInput({ outlook: mkOutlook({ suggestCheckAt: now + HOUR }) }),
      readings: mkReadings({ today: [{ at: now - HOUR, value: 112 }] }),
    });
    expect(d.action).toBe('NO_TEST');
    expect(d.rule).toBe('steady');
    expect(d.changes).toBeNull();
    expect(d.reason).toContain('105–135');
    expect(d.reason).toMatch(/112.*inside it/);
    expect(d.nextUsefulAt).toBe(now + HOUR);
    expect(d.nextUsefulWhy).toMatch(/peak/i);
  });

  it('a reading-heavy day (≥6 readings) gets called out in the NO_TEST reason', () => {
    const today = Array.from({ length: 7 }, (_, i) => ({ at: now - (7 - i) * HOUR, value: 110 + i }));
    const d = deriveTestingDecision(
      mkInput({ readings: mkReadings({ today, monthCount: 30 }) }),
    );
    expect(d.rule).toBe('steady');
    expect(d.reason).toMatch(/already taken 7 readings/i);
  });

  it('an empty day (nothing logged) → NO_TEST with honest "nothing to work from" copy', () => {
    const d = deriveTestingDecision(
      mkInput({ outlook: mkOutlook({ meals: [], activities: [] }) }),
    );
    expect(d.action).toBe('NO_TEST');
    expect(d.reason).toMatch(/nothing logged yet today/i);
  });

  it('injects the clock formatter into reasons (timezone stays a UI concern)', () => {
    const d = deriveTestingDecision(
      mkInput({
        readings: mkReadings({ today: [{ at: now - 30 * MIN, value: 62 }] }),
        formatTime: () => '5:45 pm',
      }),
    );
    expect(d.reason).toContain('(5:45 pm)');
  });
});

describe('deriveTestingDecision — integration with buildTodayOutlook', () => {
  const profile: UserProfile = {
    age: 45,
    gender: 'other',
    heightCm: 170,
    weightKg: 72,
    fastingGlucose: 105,
    activityLevel: 'light',
    region: 'global',
  };
  const dayStart = Date.UTC(2026, 5, 10);

  it('a logged lunch + no reading → the decision points at the predicted peak', () => {
    const lunch: OutlookMeal = {
      name: 'Rice + dal',
      at: dayStart + 12.5 * HOUR,
      carbsG: 60,
      gi: 62,
    };
    const t = dayStart + 13 * HOUR; // 13:00 — comfortably before the peak
    const out = buildTodayOutlook({
      profile,
      sensitivity: priorSensitivity(profile),
      isPrior: true,
      meals: [lunch],
      activities: [],
      now: t,
      dayStart,
    });
    expect(out.suggestCheckAt).not.toBeNull();
    const d = deriveTestingDecision({
      now: t,
      outlook: out,
      meds: noMeds,
      readings: mkReadings(),
    });
    expect(d.rule).toBe('learn');
    const at = d.at ?? t;
    expect(at).toBeGreaterThanOrEqual(t);
    expect(at).toBeLessThanOrEqual(t + 2 * HOUR);
  });

  it('an in-band anchored reading → NO_TEST, not a nudge', () => {
    const meal = { name: 'Lunch', at: dayStart + 12.5 * HOUR, carbsG: 45, gi: 55 };
    const readAt = dayStart + 13.75 * HOUR;
    const t = dayStart + 14 * HOUR;
    const common = {
      profile,
      sensitivity: priorSensitivity(profile),
      isPrior: false,
      meals: [meal],
      activities: [],
      now: t,
      dayStart,
    };
    // First the un-anchored curve, to read the model's own value at readAt.
    const raw = buildTodayOutlook(common);
    let nearest = raw.points[0]!;
    for (const p of raw.points) {
      if (Math.abs(p.t - readAt) < Math.abs(nearest.t - readAt)) nearest = p;
    }
    const out = buildTodayOutlook({
      ...common,
      latestReading: { at: readAt, value: nearest.mid },
    });
    const d = deriveTestingDecision({
      now: t,
      outlook: out,
      meds: noMeds,
      readings: mkReadings({ today: [{ at: readAt, value: nearest.mid }] }),
    });
    expect(d.action).toBe('NO_TEST');
    expect(d.rule).toBe('steady');
  });
});

describe('hypoRiskMeds — names only, never doses', () => {
  it('spots insulin by brand and generic fragments', () => {
    expect(hypoRiskMeds(['Lantus SoloStar'])).toEqual({ insulin: true, sulfonylurea: false });
    expect(hypoRiskMeds(['INSULIN 30/70 mix'])).toEqual({ insulin: true, sulfonylurea: false });
  });

  it('spots sulfonylureas', () => {
    expect(hypoRiskMeds(['Gliclazide 80', 'Metformin 500'])).toEqual({
      insulin: false,
      sulfonylurea: true,
    });
  });

  it('metformin, BP and thyroid meds are not hypo-risk', () => {
    expect(hypoRiskMeds(['Metformin 500 SR', 'Telmisartan 40', 'Thyronorm 50'])).toEqual({
      insulin: false,
      sulfonylurea: false,
    });
  });

  it('tolerates empty and messy input', () => {
    expect(hypoRiskMeds([])).toEqual({ insulin: false, sulfonylurea: false });
    expect(hypoRiskMeds(['', 'vitamin d3'])).toEqual({ insulin: false, sulfonylurea: false });
  });
});

describe('computeReadingBudget — vs the 2/day habit at ₹23/strip', () => {
  it('mid-month: 12 readings by day 20 → 28 skipped, ₹644 saved, projections', () => {
    const b = computeReadingBudget(12, 20, 30);
    expect(b.conventionalToDate).toBe(40);
    expect(b.skippedToDate).toBe(28);
    expect(b.rupeesSavedToDate).toBe(28 * 23);
    expect(b.projectedAdaptive).toBe(18);
    expect(b.projectedConventional).toBe(60);
    expect(b.rupeesSavedProjected).toBe((60 - 18) * 23);
  });

  it('zero readings → full savings, exactly the research ₹1,380/month figure', () => {
    const b = computeReadingBudget(0, 20, 30);
    expect(b.skippedToDate).toBe(40);
    expect(b.rupeesSavedToDate).toBe(920);
    expect(b.projectedAdaptive).toBe(0);
    expect(b.rupeesSavedProjected).toBe(60 * 23);
    expect(b.rupeesSavedProjected).toBe(1380);
  });

  it('a heavy tester never shows negative savings', () => {
    const b = computeReadingBudget(50, 20, 30);
    expect(b.skippedToDate).toBe(0);
    expect(b.rupeesSavedToDate).toBe(0);
    expect(b.projectedAdaptive).toBe(75);
  });

  it('clamps absurd day counts', () => {
    const b = computeReadingBudget(10, 99, 99);
    expect(b.daysInMonth).toBe(31);
    expect(b.monthToDateDays).toBe(31);
    expect(b.conventionalToDate).toBe(62);
  });
});

describe('recommendTier — cheapest rung that still informs', () => {
  it('insulin → Pulse floor, copy names the ₹9,660 intensive window', () => {
    const r = recommendTier({ insulin: true, sulfonylurea: false, hba1c: 7.1 });
    expect(r.tierId).toBe('pulse');
    expect(r.reason).toContain('9,660');
  });

  it('sulfonylurea → Pulse (quiet lows)', () => {
    const r = recommendTier({ insulin: false, sulfonylurea: true, hba1c: 6.9 });
    expect(r.tierId).toBe('pulse');
    expect(r.reason).toMatch(/without much warning/i);
  });

  it('HbA1c ≥ 7.5 → Pulse', () => {
    expect(recommendTier({ insulin: false, sulfonylurea: false, hba1c: 8.2 }).tierId).toBe('pulse');
  });

  it('HbA1c 6.5–7.4 → Confirm; 5.7–6.4 prediabetes → Confirm', () => {
    expect(recommendTier({ insulin: false, sulfonylurea: false, hba1c: 6.9 }).tierId).toBe('confirm');
    expect(recommendTier({ insulin: false, sulfonylurea: false, hba1c: 6.0 }).tierId).toBe('confirm');
  });

  it('normal HbA1c → Observe, spend nothing', () => {
    const r = recommendTier({ insulin: false, sulfonylurea: false, hba1c: 5.4 });
    expect(r.tierId).toBe('observe');
  });

  it('no HbA1c on file → Confirm, grounded by one ₹300–700 test', () => {
    const r = recommendTier({ insulin: false, sulfonylurea: false, hba1c: null });
    expect(r.tierId).toBe('confirm');
    expect(r.reason).toContain('300–700');
  });

  it('the recommended tier actually exists in TESTING_TIERS', () => {
    for (const hba1c of [5.2, 6.1, 6.8, 7.9, 9.4, null]) {
      const r = recommendTier({ insulin: false, sulfonylurea: false, hba1c });
      expect(TESTING_TIERS.some((t) => t.id === r.tierId)).toBe(true);
    }
  });
});

describe('TESTING_TIERS — the ladder carries the research cost math', () => {
  it('has the four rungs in ascending cost order', () => {
    expect(TESTING_TIERS.map((t) => t.id)).toEqual([
      'observe',
      'confirm',
      'pulse',
      'intensive',
    ]);
    for (let i = 1; i < TESTING_TIERS.length; i += 1) {
      expect(TESTING_TIERS[i]!.monthlyInr).toBeGreaterThan(TESTING_TIERS[i - 1]!.monthlyInr);
    }
  });

  it('prices match the India research figures (₹1,610 pulse, ₹9,660 full-time)', () => {
    expect(TESTING_TIERS.find((t) => t.id === 'pulse')!.monthlyInr).toBe(1610);
    expect(TESTING_TIERS.find((t) => t.id === 'intensive')!.monthlyInr).toBe(9660);
    const confirm = TESTING_TIERS.find((t) => t.id === 'confirm')!;
    const confirmText = [confirm.costLabel, ...confirm.includes].join(' ');
    expect(confirmText).toContain('300–700');
    expect(confirmText).toContain('1,500–2,500');
    expect(confirmText).toContain('1,380');
    expect(TESTING_TIERS.find((t) => t.id === 'observe')!.costLabel).toContain('₹0');
  });

  it('every rung names when to step up, and the paid rungs when to step back down', () => {
    for (const t of TESTING_TIERS) {
      expect(t.stepUpWhen.length).toBeGreaterThan(10);
      expect(t.bestFor.length).toBeGreaterThan(10);
      if (t.id !== 'observe') expect(t.stepDownWhen!.length).toBeGreaterThan(10);
    }
  });

  it('no rung makes cure / treat / guarantee claims (danger-language scan)', () => {
    const banned = /\b(cure|cures|cured|reversal|reverses|reversed|guarantee|guarantees|heal|heals|healed|treats?)\b/i;
    for (const t of TESTING_TIERS) {
      const all = [t.name, t.tagline, t.costLabel, ...t.includes, t.bestFor, t.stepUpWhen, t.stepDownWhen ?? '']
        .join(' ');
      expect(all, `tier ${t.id} must stay in bounds`).not.toMatch(banned);
    }
  });

  it('the pulse rung says the sensor price and the 15-day window', () => {
    const pulse = TESTING_TIERS.find((t) => t.id === 'pulse')!;
    const text = [pulse.costLabel, ...pulse.includes].join(' ');
    expect(text).toContain('4,830');
    expect(text).toMatch(/15 day/i);
  });
});

describe('claim policy constants — the honesty guardrails', () => {
  it('states plainly that no camera can measure glucose', () => {
    expect(NO_CAMERA_GLUCOSE_CLAIM).toMatch(/glucose/i);
    expect(NO_CAMERA_GLUCOSE_CLAIM).toMatch(/camera/i);
    expect(NO_CAMERA_GLUCOSE_CLAIM).toMatch(/no app or camera/i);
    expect(NO_CAMERA_GLUCOSE_CLAIM).toMatch(/regulator/i);
  });

  it('the BP guardrail demands a validated cuff', () => {
    expect(CUFFLESS_BP_LIMIT).toMatch(/validated cuff/i);
    expect(CUFFLESS_BP_LIMIT).toMatch(/not accurate enough/i);
  });

  it('the principle is one sentence, as a principle should be', () => {
    expect(ADAPTIVE_TESTING_PRINCIPLE).toMatch(/only when it can change/i);
    expect(ADAPTIVE_TESTING_PRINCIPLE.length).toBeLessThan(80);
  });
});
