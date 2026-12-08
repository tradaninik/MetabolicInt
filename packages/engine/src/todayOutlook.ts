// Today's glucose outlook — an intraday estimate, not a measurement.
//
// buildTodayOutlook combines TODAY's logged meals, activity and (optionally) a
// recent reading into one expected glucose curve for the rest of the IST day:
//   baseline + Σ meal spikes (estimateGlucoseSpike per meal, activity-aware)
//            + Σ standalone activity dips (walks/exercise not tied to a meal)
//            ± an anchor offset if the user logged a reading today.
// Every point carries an uncertainty band that widens with the meal stack,
// with distance into the future, and when the sensitivity is still the
// population prior rather than the user's own fit.
//
// Deterministic and pure: same inputs → same curve, no I/O, no randomness.
// Educational / heuristic — NOT a clinical prediction, never a dosing input.

import type { UserProfile } from './types';
import { estimateGlucoseSpike } from './glucose';
import { clamp } from './nutrition';

export interface OutlookMeal {
  /** display name, e.g. "Idli + sambar" */
  name: string;
  /** epoch ms when the meal was eaten */
  at: number;
  /** total carbs in grams */
  carbsG: number;
  /** carb-weighted glycemic index of the meal (0-100) */
  gi: number;
}

export interface OutlookActivity {
  /** walk | yoga | strength | run | ... */
  type: string;
  /** epoch ms when the activity started */
  at: number;
  /** duration in minutes */
  minutes: number;
}

export interface TodayOutlookInput {
  profile: UserProfile;
  /** sensitivity, mg/dL per gram of carb (learned or prior) */
  sensitivity: number;
  /** true when the sensitivity is still the population prior */
  isPrior: boolean;
  /** today's meals, oldest first */
  meals: OutlookMeal[];
  /** today's activities, oldest first */
  activities: OutlookActivity[];
  /** hours slept the prior night, if known */
  sleepHoursPrior?: number;
  /** latest glucose reading today (mg/dL), used to anchor the curve */
  latestReading?: { at: number; value: number } | null;
  /** anchor "now" (epoch ms) */
  now: number;
  /** start of the IST day (epoch ms), from istDayBounds */
  dayStart: number;
  /** what-if: extra minutes of walking starting at `now` */
  extraWalkMin?: number;
}

export interface OutlookPoint {
  /** epoch ms */
  t: number;
  /** expected glucose, mg/dL */
  mid: number;
  /** band lower bound */
  low: number;
  /** band upper bound */
  high: number;
}

export interface OutlookMealResult {
  name: string;
  at: number;
  carbsG: number;
  gi: number;
  /** predicted rise above baseline for this meal, mg/dL */
  deltaMgDl: number;
  /** minutes from the meal to its predicted peak */
  timeToPeakMin: number;
  /** minutes of activity within 2 h after the meal (already discounted) */
  countedActivityMin: number;
}

export interface OutlookActivityResult {
  type: string;
  at: number;
  minutes: number;
  /** false when the activity fell within 2 h of a meal (its effect is already
   *  inside that meal's spike, so it is NOT applied again to the baseline) */
  standalone: boolean;
}

export interface TodayOutlook {
  /** 15-minute grid covering 05:00 IST to max(23:00 IST, now + 2 h) */
  points: OutlookPoint[];
  /** grid point nearest to `now` (null when now is outside the grid) */
  current: OutlookPoint | null;
  /** band over the next 2 hours */
  next2h: { low: number; high: number };
  /** highest expected point from now to the end of the day (null if none) */
  peak: { at: number; mid: number } | null;
  /** best single moment to confirm the model with a reading, if any */
  suggestCheckAt: number | null;
  meals: OutlookMealResult[];
  activities: OutlookActivityResult[];
  sleepHoursPrior?: number;
  /** true when the curve was anchored to a real reading today */
  anchored: boolean;
  /** mg/dL the anchor shifted the curve by (0 when not anchored) */
  anchorOffsetMgDl: number;
  confidence: 'low' | 'medium' | 'high';
  /** one-line basis, e.g. "2 meals · 2 activities · learned sensitivity" */
  basis: string;
  /** the curve's un-anchored starting level, mg/dL */
  baseline: number;
}

const STEP_MS = 15 * 60_000;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** Meals with at least this many carbs get a "check around <peak>" nudge. */
const CHECK_NUDGE_MIN_CARBS = 20;

/** Rise for 0..tPeak, exponential decay after; ~0 by tPeak + 4 h. */
function mealShape(elapsedMin: number, tPeakMin: number): number {
  if (elapsedMin < 0) return 0;
  if (elapsedMin <= tPeakMin) return elapsedMin / Math.max(1, tPeakMin);
  const decayMin = elapsedMin - tPeakMin;
  if (decayMin > 240) return 0;
  return Math.exp(-decayMin / 75);
}

/**
 * Standalone activity dip: ramps in 15 min after the activity ENDS, holds
 * ~30 min, then fades. Muscle glucose uptake keeps working after movement
 * stops, so the effect outlasts the activity itself.
 */
function activityShape(elapsedSinceEndMin: number): number {
  if (elapsedSinceEndMin < 0) return 0;
  if (elapsedSinceEndMin <= 15) return elapsedSinceEndMin / 15;
  if (elapsedSinceEndMin <= 45) return 1;
  return Math.exp(-(elapsedSinceEndMin - 45) / 40);
}

/** mg/dL a standalone activity can take off the curve (capped). */
function activityMaxDrop(minutes: number): number {
  return clamp(0.3 * minutes, 0, 28);
}

/** Predict the intraday glucose outlook. Pure & deterministic. */
export function buildTodayOutlook(input: TodayOutlookInput): TodayOutlook {
  const { profile, sensitivity, isPrior, now, dayStart } = input;
  const meals = [...(input.meals ?? [])].sort((a, b) => a.at - b.at);
  const activities = [...(input.activities ?? [])].sort((a, b) => a.at - b.at);
  const extraWalkMin = Math.max(0, Math.min(240, input.extraWalkMin ?? 0));

  // --- 1. Per-meal spikes (activity-aware, time-of-day aware). -------------
  const mealResults: OutlookMealResult[] = meals.map((m) => {
    const activityAfterMin = activities
      .filter((a) => a.at >= m.at && a.at <= m.at + 2 * HOUR_MS)
      .reduce((s, a) => s + a.minutes, 0);
    const spike = estimateGlucoseSpike({
      carbsG: m.carbsG,
      gi: m.gi,
      sensitivity,
      activityAfterMin,
      sleepHoursPrior: input.sleepHoursPrior,
      mealAt: m.at,
    });
    return {
      name: m.name,
      at: m.at,
      carbsG: m.carbsG,
      gi: m.gi,
      deltaMgDl: spike.deltaMgDl,
      timeToPeakMin: spike.timeToPeakMin,
      countedActivityMin: activityAfterMin,
    };
  });

  // --- 2. Standalone activities (not within 2 h after any meal). -----------
  const standaloneFlags = activities.map(
    (a) => !meals.some((m) => a.at >= m.at && a.at <= m.at + 2 * HOUR_MS),
  );
  const activityResults: OutlookActivityResult[] = activities.map((a, i) => ({
    type: a.type,
    at: a.at,
    minutes: a.minutes,
    standalone: standaloneFlags[i] ?? false,
  }));

  // A what-if walk always counts as standalone (it starts "now").
  const whatIfWalk =
    extraWalkMin > 0
      ? { at: now, minutes: extraWalkMin }
      : null;

  // --- 3. Baseline + curve evaluation on a 15-minute grid. -----------------
  const baseline =
    profile.fastingGlucose != null && profile.fastingGlucose > 0
      ? profile.fastingGlucose
      : profile.diabetic
        ? 125
        : 100;

  const gridStart = dayStart + 5 * HOUR_MS; // 05:00 IST
  const gridEnd = Math.max(dayStart + 23 * HOUR_MS, now + 2 * HOUR_MS);
  const times: number[] = [];
  for (let t = gridStart; t <= gridEnd; t += STEP_MS) times.push(t);
  if (times.length === 0) times.push(gridStart);

  const rawAt = (t: number): number => {
    let v = baseline;
    for (const m of mealResults) {
      v += m.deltaMgDl * mealShape((t - m.at) / 60_000, m.timeToPeakMin);
    }
    for (let i = 0; i < activities.length; i += 1) {
      if (!standaloneFlags[i]) continue;
      const a = activities[i];
      if (!a) continue;
      const endMin = (t - (a.at + a.minutes * 60_000)) / 60_000;
      v -= activityMaxDrop(a.minutes) * activityShape(endMin);
    }
    if (whatIfWalk) {
      const endMin = (t - (whatIfWalk.at + whatIfWalk.minutes * 60_000)) / 60_000;
      v -= activityMaxDrop(whatIfWalk.minutes) * activityShape(endMin);
    }
    return v;
  };

  // --- 4. Anchor to today's latest reading (calibration offset). -----------
  const reading = input.latestReading ?? null;
  let anchored = false;
  let anchorOffset = 0;
  if (reading && Number.isFinite(reading.value) && reading.at >= dayStart && reading.at <= now) {
    const residual = reading.value - rawAt(reading.at);
    // A reading can only move the curve so far — it calibrates, it does not
    // replace the model. Huge residuals usually mean stale data, not physics.
    anchorOffset = clamp(residual, -60, 60);
    anchored = true;
  }

  const valueAt = (t: number): number => clamp(rawAt(t) + anchorOffset, 60, 400);

  // --- 5. Points + uncertainty band. ---------------------------------------
  const points: OutlookPoint[] = times.map((t) => {
    const mid = valueAt(t);
    const mealStack = mealResults.reduce(
      (s, m) => s + m.deltaMgDl * mealShape((t - m.at) / 60_000, m.timeToPeakMin),
      0,
    );
    const futureHours = clamp((t - now) / HOUR_MS, 0, 3);
    let half = 9 + 0.16 * mealStack + (isPrior ? 7 : 0) + 5 * futureHours;
    half = clamp(half, 9, 45);
    return {
      t,
      mid: Math.round(mid),
      low: Math.round(mid - half),
      high: Math.round(mid + half),
    };
  });

  // --- 6. Current / next-2h / peak / check nudge. --------------------------
  let current: OutlookPoint | null = null;
  let bestDist = Infinity;
  for (const p of points) {
    const d = Math.abs(p.t - now);
    if (d < bestDist) {
      bestDist = d;
      current = p;
    }
  }

  const future = points.filter((p) => p.t >= now - STEP_MS);
  const window2h = points.filter((p) => p.t >= now && p.t <= now + 2 * HOUR_MS);
  const bandSrc = window2h.length > 0 ? window2h : (future.length > 0 ? future.slice(0, 1) : points.slice(-1));
  const next2h = bandSrc.length
    ? {
        low: Math.min(...bandSrc.map((p) => p.low)),
        high: Math.max(...bandSrc.map((p) => p.high)),
      }
    : { low: 0, high: 0 };

  let peak: { at: number; mid: number } | null = null;
  for (const p of future) {
    if (!peak || p.mid > peak.mid) peak = { at: p.t, mid: p.mid };
  }

  // Check nudge: the nearest upcoming (or just-passed) peak of a meaningful meal.
  let suggestCheckAt: number | null = null;
  for (const m of mealResults) {
    if (m.carbsG < CHECK_NUDGE_MIN_CARBS) continue;
    const peakAt = m.at + m.timeToPeakMin * 60_000;
    if (peakAt < now - 15 * 60_000) continue; // peaked long ago — no point nudging
    if (peakAt > gridEnd) continue;
    if (suggestCheckAt === null || peakAt < suggestCheckAt) suggestCheckAt = peakAt;
  }

  // --- 7. Confidence + basis. ----------------------------------------------
  const hasReading = anchored;
  const confidence: TodayOutlook['confidence'] =
    !isPrior && hasReading && meals.length > 0
      ? 'high'
      : meals.length > 0
        ? 'medium'
        : 'low';

  const basis =
    `${meals.length} meal${meals.length === 1 ? '' : 's'} · ` +
    `${activities.length} activit${activities.length === 1 ? 'y' : 'ies'} · ` +
    `sensitivity ${sensitivity.toFixed(2)} mg/dL per g carb ` +
    `(${isPrior ? 'population prior' : 'learned from your pairs'})`;

  return {
    points,
    current,
    next2h,
    peak,
    suggestCheckAt,
    meals: mealResults,
    activities: activityResults,
    sleepHoursPrior: input.sleepHoursPrior,
    anchored,
    anchorOffsetMgDl: Math.round(anchorOffset),
    confidence,
    basis,
    baseline: Math.round(baseline + anchorOffset),
  };
}

export { STEP_MS as OUTLOOK_STEP_MS, DAY_MS as OUTLOOK_DAY_MS };
