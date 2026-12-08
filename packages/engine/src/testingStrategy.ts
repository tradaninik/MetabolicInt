// P9-c (adaptive testing): when is a glucose reading worth taking?
//
// The R&D review behind this feature (2026-12) settled one principle:
// a reading is worth a fingertip and ₹23 only when it can CHANGE A DECISION —
// treat a possible low, catch a runaway high, settle a drift between the
// model and reality, or teach the app your carb response. Otherwise: skip it.
//
// This module turns that principle into code:
//   deriveTestingDecision() — the "should I test now?" brain
//   computeReadingBudget()   — readings this month vs a 2/day habit, ₹ saved
//   TESTING_TIERS            — the tiered stack (Observe / Confirm / Pulse /
//                              Intensive) with the India cost math
//   recommendTier()          — which tier fits this user
//
// Pure and deterministic like the rest of the engine: no I/O, no randomness,
// no dosing advice. Insulin/sulfonylurea users get low-blood-sugar caution,
// never a dose hint. Copy keeps the disclaimer discipline: no cure / treat /
// guarantee language anywhere.
//
// Costs are the India figures from the R&D review:
//   2 fingersticks/day  ≈ ₹1,380/month  → ₹23 per strip
//   15-day CGM pulse each quarter (Libre 2 Plus ≈ ₹4,830/sensor) ≈ ₹1,610/month
//   full-time CGM       ≈ ₹9,660/month
//   quarterly HbA1c     ₹300–700 · validated home BP cuff ₹1,500–2,500 once

import type { TodayOutlook } from './todayOutlook';

// ---------------------------------------------------------------------------
// Thresholds & costs
// ---------------------------------------------------------------------------

/** At/below this a reading is a low that needs acting on (mg/dL). */
export const HYPO_MGDL = 70;
/** Band minimum brushing this in the next 3 h → caution before it dips. */
export const LOW_CAUTION_MGDL = 78;
/** A reading at/above this deserves a second look 15 minutes later. */
export const HIGH_FLAG_MGDL = 180;
/** How far the model had to be dragged to match your reading (mg/dL). */
export const DRIFT_MGDL = 45;

/** The "doctor's classic" regimen the adaptive plan is measured against. */
export const CONVENTIONAL_TESTS_PER_DAY = 2;
/** Derived from ₹1,380/month at 2 tests/day (India, R&D review 2026-12). */
export const FINGERSTICK_COST_INR = 23;
/** 15-day sensor each quarter, Libre 2 Plus class (India). */
export const CGM_PULSE_MONTHLY_INR = 1610;
/** Full-time CGM, Libre 2 Plus class (India). */
export const CGM_FULLTIME_MONTHLY_INR = 9660;
/** Quarterly HbA1c lab test (India). */
export const HBA1C_QUARTERLY_INR: readonly [number, number] = [300, 700];
/** Validated home BP cuff, one-time (India). */
export const BP_CUFF_UPFRONT_INR: readonly [number, number] = [1500, 2500];

// ---------------------------------------------------------------------------
// Claim policy — what this app will never say
// ---------------------------------------------------------------------------

/** Face-scan honesty rule (FDA has warned about camera "glucose" claims). */
export const NO_CAMERA_GLUCOSE_CLAIM =
  'No app or camera can measure blood glucose from your face or a fingertip photo — none has cleared any regulator. Vitals like pulse and breathing can be read from a camera; glucose cannot.';

/** AHA position on cuffless BP, stated as the guardrail it is. */
export const CUFFLESS_BP_LIMIT =
  'Phone-camera blood pressure is not accurate enough to diagnose or rule out hypertension — confirm with a validated cuff.';

/** The one-line principle this whole module implements. */
export const ADAPTIVE_TESTING_PRINCIPLE =
  'Take a reading only when it can change what you do next.';

// ---------------------------------------------------------------------------
// Med classification (names only — never doses)
// ---------------------------------------------------------------------------

export interface HypoRiskMeds {
  insulin: boolean;
  sulfonylurea: boolean;
}

const INSULIN_FRAGMENTS = [
  'insulin', 'lantus', 'humalog', 'mixtard', 'glargine', 'lispro', 'levemir',
  'degludec', 'tresiba', 'novorapid', 'novomix', 'actrapid', 'fiasp', 'afrezza',
];
const SU_FRAGMENTS = [
  'glimepiride', 'gliclazide', 'glipizide', 'glibenclamide', 'glyburide',
  'diamicron', 'glimy', 'glimisave', 'amaryl', 'glycomet gp',
];

/** True when any of the given med names suggests insulin / sulfonylurea use.
 * Name-fragment matching only — the app never stores doses. */
export function hypoRiskMeds(names: readonly string[]): HypoRiskMeds {
  const lower = names.map((n) => (n ?? '').toLowerCase()).filter(Boolean);
  return {
    insulin: lower.some((n) => INSULIN_FRAGMENTS.some((f) => n.includes(f))),
    sulfonylurea: lower.some((n) => SU_FRAGMENTS.some((f) => n.includes(f))),
  };
}

// ---------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------

export interface TestingReadingsContext {
  /** today's readings, oldest first (mg/dL) */
  today: { at: number; value: number }[];
  /** readings logged this calendar month */
  monthCount: number;
  /** readings ≤ 70 mg/dL in the last 14 days */
  recentLows: number;
}

export interface TestingStrategyInput {
  /** epoch ms "now" — must match the outlook's `now` */
  now: number;
  /** the outlook computed by buildTodayOutlook for this moment */
  outlook: TodayOutlook;
  meds: HypoRiskMeds;
  readings: TestingReadingsContext;
  /** latest HbA1c in %, if known (affects copy only) */
  hba1c?: number | null;
  /** injectable clock formatter so reasons can say "around 5:45 pm" —
   * the engine stays timezone-agnostic; the default says "in N min" */
  formatTime?: (epochMs: number) => string;
}

export type TestingAction = 'NO_TEST' | 'TEST_NOW' | 'TEST_AT' | 'VERIFY_TREND';

export interface TestingDecision {
  action: TestingAction;
  /** for TEST_AT: epoch ms when the reading is worth taking */
  at: number | null;
  severity: 'info' | 'attention' | 'urgent';
  headline: string;
  reason: string;
  /** the decision this reading would actually change (null when none) */
  changes: string | null;
  /** for NO_TEST: the next moment a reading becomes worth it */
  nextUsefulAt: number | null;
  nextUsefulWhy: string | null;
  /** stable rule id (tests + debugging) */
  rule: string;
}

const MIN = 60_000;
const HOUR = 3_600_000;

function inMin(from: number, to: number): string {
  const m = Math.round((to - from) / MIN);
  if (Math.abs(m) <= 1) return 'now';
  if (m < 0) {
    const a = -m;
    return a < 60 ? `${a} min ago` : `${Math.floor(a / 60)} h ago`;
  }
  if (m < 60) return `in ${m} min`;
  const h = Math.floor(m / 60);
  return `in ${h} h`;
}

/** Lowest band point in [from, to] plus when it happens. */
function lowestBand(
  points: ReadonlyArray<{ t: number; low: number }>,
  from: number,
  to: number,
): { low: number; at: number } | null {
  let best: { low: number; at: number } | null = null;
  for (const p of points) {
    if (p.t < from || p.t > to) continue;
    if (!best || p.low < best.low) best = { low: p.low, at: p.t };
  }
  return best;
}

function round(n: number): number {
  return Math.round(n);
}

/** "Should I test now?" — pure, deterministic, priority-ordered rules. */
export function deriveTestingDecision(input: TestingStrategyInput): TestingDecision {
  const { now, outlook, meds, readings } = input;
  const fmt = input.formatTime ?? ((t: number) => inMin(now, t));
  const latest =
    readings.today.length > 0 ? readings.today[readings.today.length - 1]! : null;
  const band = outlook.next2h;
  const bandStr = `${round(band.low)}–${round(band.high)} mg/dL`;

  // R1 — a low already on the books today: the one truly urgent recheck. ----
  if (latest && latest.value <= HYPO_MGDL) {
    return {
      action: 'TEST_NOW',
      at: null,
      severity: 'urgent',
      headline: 'Check again now',
      reason: `Your last reading today was ${round(latest.value)} mg/dL (${fmt(latest.at)}). If this one is also ≤ 70, follow your low-blood-sugar plan — 15 g of fast carbs, rest, recheck in 15 minutes.`,
      changes: 'whether to take fast carbs and sit down until it climbs back',
      nextUsefulAt: null,
      nextUsefulWhy: null,
      rule: 'latest-low',
    };
  }

  // R2 — the estimate itself dips toward a low within the next 3 h. ---------
  const dip = lowestBand(outlook.points, now, now + 3 * HOUR);
  if (dip && dip.low <= HYPO_MGDL) {
    return {
      action: 'TEST_NOW',
      at: dip.at,
      severity: 'urgent',
      headline: 'A reading is worth it now',
      reason: `The estimate for the next few hours dips to about ${round(dip.low)} mg/dL around ${fmt(dip.at)} (${bandStr} band). A real number now tells you whether to act before it gets there.`,
      changes: 'whether to eat something small before the dip — or hold the walk',
      nextUsefulAt: null,
      nextUsefulWhy: null,
      rule: 'band-dip-low',
    };
  }
  if (
    dip &&
    dip.low <= LOW_CAUTION_MGDL &&
    (meds.insulin || meds.sulfonylurea || readings.recentLows > 0)
  ) {
    return {
      action: 'TEST_AT',
      at: Math.max(now, dip.at - 15 * MIN),
      severity: 'attention',
      headline: 'Check just before the dip',
      reason: `The estimate brushes ${round(dip.low)} mg/dL around ${fmt(dip.at)}${meds.insulin || meds.sulfonylurea ? ' and you are on medicines that can drop glucose without warning' : readings.recentLows > 0 ? ' and you have logged lows in the last two weeks' : ''}. One reading just before the dip is cheap insurance.`,
      changes: 'whether to snack before it dips — the estimate is not a measurement',
      nextUsefulAt: null,
      nextUsefulWhy: null,
      rule: 'band-dip-caution',
    };
  }

  // R3 — a very high latest reading: direction matters more than the number.
  if (latest && latest.value >= HIGH_FLAG_MGDL) {
    return {
      action: 'VERIFY_TREND',
      at: Math.max(now, latest.at + 15 * MIN),
      severity: 'attention',
      headline: 'One more, 15 minutes apart',
      reason: `Your last reading today was ${round(latest.value)} mg/dL. A single high can be a bad strip or a heavy meal; two highs in a row are a pattern your doctor will want to know about. Drink water, log another one, and call your clinic if it stays up and you feel unwell.`,
      changes: 'whether today is a one-off or a pattern worth a doctor call',
      nextUsefulAt: null,
      nextUsefulWhy: null,
      rule: 'latest-high',
    };
  }

  // R4 — drift: the model had to be dragged far to match your reading. ------
  if (outlook.anchored && Math.abs(outlook.anchorOffsetMgDl) >= DRIFT_MGDL) {
    const dir = outlook.anchorOffsetMgDl > 0 ? 'above' : 'below';
    return {
      action: 'TEST_NOW',
      at: null,
      severity: 'attention',
      headline: 'Reality is off the estimate',
      reason: `Your reading today sat ${Math.abs(outlook.anchorOffsetMgDl)} mg/dL ${dir} where meals + movement said it should be, so the whole curve was pulled to match. One more reading shows whether that was real or a one-off — and whether today's estimate deserves trust.`,
      changes: 'whether to trust today\'s curve or re-anchor it from scratch',
      nextUsefulAt: null,
      nextUsefulWhy: null,
      rule: 'drift',
    };
  }

  // R5 — calibration: still on the population guess, and today has a peak. --
  const canLearn =
    readings.today.length === 0 &&
    outlook.suggestCheckAt != null &&
    outlook.confidence !== 'high';
  if (canLearn) {
    const at = Math.max(now, outlook.suggestCheckAt!);
    return {
      action: at === now ? 'TEST_NOW' : 'TEST_AT',
      at: at === now ? null : at,
      severity: 'info',
      headline:
        at === now
          ? 'One optional reading now — the peak is passing'
          : 'One optional reading would pay for itself',
      reason: `You have logged meals but no reading today, and the app is still guessing your carb response from a population average. A single reading near the predicted peak (${fmt(outlook.suggestCheckAt!)}) turns that guess into your own number.`,
      changes: 'every future estimate — your own sensitivity instead of the population prior',
      nextUsefulAt: null,
      nextUsefulWhy: null,
      rule: 'learn',
    };
  }

  // R6 — default: nothing in the next few hours depends on a number. --------
  const latestPart = latest
    ? `, and your last reading (${round(latest.value)}, ${fmt(latest.at)}) sits ${
        latest.value >= band.low - 5 && latest.value <= band.high + 5 ? 'inside it' : 'close to it'
      }`
    : '';
  const spareNote =
    readings.today.length >= 6
      ? ` You have already taken ${readings.today.length} readings today — the next one changes nothing.`
      : '';
  const nextUsefulAt = outlook.suggestCheckAt && outlook.suggestCheckAt > now
    ? outlook.suggestCheckAt
    : null;

  return {
    action: 'NO_TEST',
    at: null,
    severity: 'info',
    headline: 'No reading needed right now',
    reason:
      outlook.meals.length === 0 && (outlook.activities ?? []).length === 0
        ? `Nothing logged yet today — the outlook has nothing to work from, so there is no decision a reading would change. Log a meal or a walk and this card gets opinionated.`
        : `Your estimate for the next 2 hours is ${bandStr}${latestPart}, and nothing you would do in that window depends on a number.${spareNote}`,
    changes: null,
    nextUsefulAt,
    nextUsefulWhy: nextUsefulAt
      ? 'the predicted peak of your last meaningful meal — optional, it sharpens every future estimate'
      : 'before your next big meal — that is when a number starts to matter again',
    rule: 'steady',
  };
}

// ---------------------------------------------------------------------------
// The reading budget (vs the classic 2/day habit)
// ---------------------------------------------------------------------------

export interface ReadingBudget {
  monthCount: number;
  daysInMonth: number;
  monthToDateDays: number;
  conventionalToDate: number;
  skippedToDate: number;
  rupeesSavedToDate: number;
  projectedAdaptive: number;
  projectedConventional: number;
  rupeesSavedProjected: number;
}

/** Compare this month's readings against a 2/day habit at ₹23/strip. */
export function computeReadingBudget(
  monthCount: number,
  monthToDateDays: number,
  daysInMonth: number,
): ReadingBudget {
  const dim = Math.max(28, Math.min(31, Math.round(daysInMonth) || 30));
  const daysSoFar = Math.max(1, Math.min(dim, Math.round(monthToDateDays) || 1));
  const conventionalToDate = CONVENTIONAL_TESTS_PER_DAY * daysSoFar;
  const skippedToDate = Math.max(0, conventionalToDate - monthCount);
  const projectedAdaptive =
    monthCount > 0 ? Math.max(1, Math.round((monthCount / daysSoFar) * dim)) : 0;
  const projectedConventional = CONVENTIONAL_TESTS_PER_DAY * dim;
  return {
    monthCount,
    daysInMonth: dim,
    monthToDateDays: daysSoFar,
    conventionalToDate,
    skippedToDate,
    rupeesSavedToDate: skippedToDate * FINGERSTICK_COST_INR,
    projectedAdaptive,
    projectedConventional,
    rupeesSavedProjected: Math.max(0, projectedConventional - projectedAdaptive) * FINGERSTICK_COST_INR,
  };
}

// ---------------------------------------------------------------------------
// The tiered stack (research: tiered ladder + India cost math)
// ---------------------------------------------------------------------------

export type TestingTierId = 'observe' | 'confirm' | 'pulse' | 'intensive';

export interface TestingTier {
  id: TestingTierId;
  name: string;
  tagline: string;
  /** display label, e.g. "₹0 / month" */
  costLabel: string;
  /** rough steady-state ₹/month, for sorting/comparison */
  monthlyInr: number;
  includes: string[];
  bestFor: string;
  stepUpWhen: string;
  stepDownWhen: string | null;
}

export const TESTING_TIERS: readonly TestingTier[] = [
  {
    id: 'observe',
    name: 'Observe',
    tagline: 'Everything free, always',
    costLabel: '₹0 / month',
    monthlyInr: 0,
    includes: [
      'Photo meal logging with carb + GI estimates',
      'Movement, sleep and medicine-adherence tracking',
      "Today's glucose outlook band (an estimate, never a measurement)",
    ],
    bestFor: 'Everyone — this layer never goes away.',
    stepUpWhen: 'You want numbers a decision can hang on, or your doctor asks for readings.',
    stepDownWhen: null,
  },
  {
    id: 'confirm',
    name: 'Confirm',
    tagline: 'Quarterly labs + decision-driven fingersticks',
    costLabel: '≈₹100–230 / month + one-time cuff',
    monthlyInr: 165,
    includes: [
      'Quarterly HbA1c — ₹300–700 per test',
      'Validated home BP cuff — ₹1,500–2,500, once',
      'Fingersticks only when this card says one would change a decision (a 2/day habit, ≈₹1,380/month, is the ceiling, not the goal)',
    ],
    bestFor: 'Stable Type 2, prediabetes, or anyone whose doctor asks for quarterly numbers.',
    stepUpWhen: 'You want to see what happens BETWEEN the fingersticks — overnight lows, meal spikes.',
    stepDownWhen: 'Two quiet quarters in a row (HbA1c steady, no lows) — ask your doctor about thinning out.',
  },
  {
    id: 'pulse',
    name: 'Pulse',
    tagline: 'A 15-day CGM window every quarter',
    costLabel: '≈₹1,610 / month',
    monthlyInr: CGM_PULSE_MONTHLY_INR,
    includes: [
      'FreeStyle Libre 2 Plus class sensor, 15 days, every quarter (≈₹4,830 per sensor)',
      'Each pulse re-fits your carb sensitivity from real curves',
      'Checks for overnight lows fingersticks never see, plus the quarterly HbA1c',
    ],
    bestFor: 'Newly diagnosed, therapy changes, unexplained highs/lows, sulfonylurea users.',
    stepUpWhen: 'Your doctor wants the full picture, or you are starting insulin.',
    stepDownWhen: 'The last two pulses look alike — the pattern is stable.',
  },
  {
    id: 'intensive',
    name: 'Intensive',
    tagline: 'Full-time CGM, usually a window not a lifestyle',
    costLabel: '≈₹9,660 / month',
    monthlyInr: CGM_FULLTIME_MONTHLY_INR,
    includes: [
      'Continuous CGM wear',
      'Typically a 2–4 week window: dose changes, illness, pregnancy, travel',
      'Step back down to Pulse once the new routine settles',
    ],
    bestFor: 'Insulin users, pregnancy, or while a regimen change settles.',
    stepUpWhen: 'Anything about your routine is in motion — that is the window CGM earns its cost.',
    stepDownWhen: 'Two stable weeks on the new routine — back to Pulse with your doctor.',
  },
];

export interface TierRecommendation {
  tierId: TestingTierId;
  tier: TestingTier;
  reason: string;
}

/** Which rung of the ladder fits this user (cheapest that still informs). */
export function recommendTier(input: {
  insulin: boolean;
  sulfonylurea: boolean;
  hba1c?: number | null;
}): TierRecommendation {
  const tier = (id: TestingTierId): TestingTier =>
    TESTING_TIERS.find((t) => t.id === id)!;

  if (input.insulin) {
    return {
      tierId: 'pulse',
      tier: tier('pulse'),
      reason:
        'You are on insulin, so your floor is Pulse — a quarterly CGM window catches the lows fingersticks miss. Step up to full-time CGM (≈₹9,660/month) only for 2–4 week windows: dose changes, illness, travel. Step back down with your doctor.',
    };
  }
  if (input.sulfonylurea) {
    return {
      tierId: 'pulse',
      tier: tier('pulse'),
      reason:
        'Sulfonylureas can drop glucose without much warning. A quarterly CGM pulse (≈₹1,610/month) checks for quiet lows, on top of the quarterly HbA1c.',
    };
  }
  if (input.hba1c != null && input.hba1c >= 7.5) {
    return {
      tierId: 'pulse',
      tier: tier('pulse'),
      reason: `Your HbA1c is ${input.hba1c.toFixed(1)}% — at this level the between-readings story (overnight, after meals) is where the decisions are. A quarterly pulse plus HbA1c is the cheapest way to see it.`,
    };
  }
  if (input.hba1c != null && input.hba1c >= 6.5) {
    return {
      tierId: 'confirm',
      tier: tier('confirm'),
      reason: `HbA1c ${input.hba1c.toFixed(1)}% with no insulin/sulfonylurea on file — quarterly HbA1c plus decision-driven fingersticks usually tell you enough between labs.`,
    };
  }
  if (input.hba1c != null && input.hba1c >= 5.7) {
    return {
      tierId: 'confirm',
      tier: tier('confirm'),
      reason:
        'Prediabetes — a quarterly HbA1c (₹300–700) catches drift while it is still cheap to turn, and the free layer does the daily watching.',
    };
  }
  if (input.hba1c != null) {
    return {
      tierId: 'observe',
      tier: tier('observe'),
      reason: `HbA1c ${input.hba1c.toFixed(1)}% is in the normal range — the free layer plus your next routine panel is enough. Spend nothing until something changes.`,
    };
  }
  return {
    tierId: 'confirm',
    tier: tier('confirm'),
    reason:
      'No HbA1c on file yet — one test (₹300–700) grounds the whole ladder: it decides whether you need the paid rungs at all.',
  };
}
