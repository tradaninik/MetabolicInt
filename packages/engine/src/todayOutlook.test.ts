// Unit tests for buildTodayOutlook — the intraday glucose estimate.
//
// Times are chosen so the time-of-day factor inside estimateGlucoseSpike
// stays neutral (hours 10–17 local): no dawn-phenomenon or evening bump,
// so the numbers below depend only on the mechanics under test.
import { describe, expect, it } from 'vitest';
import { buildTodayOutlook, type OutlookMeal, type TodayOutlookInput } from './todayOutlook';
import type { UserProfile } from './types';
import { priorSensitivity } from './prior';

const HOUR = 3_600_000;

const profile: UserProfile = {
  age: 45,
  gender: 'other',
  heightCm: 170,
  weightKg: 72,
  fastingGlucose: 105,
  activityLevel: 'light',
  region: 'global',
};

const dayStart = Date.UTC(2026, 5, 10); // a fixed IST day boundary input
const now = dayStart + 14 * HOUR; // 14:00

function makeInput(over: Partial<TodayOutlookInput> = {}): TodayOutlookInput {
  return {
    profile,
    sensitivity: priorSensitivity(profile),
    isPrior: true,
    meals: [],
    activities: [],
    now,
    dayStart,
    ...over,
  };
}

function midAt(out: ReturnType<typeof buildTodayOutlook>, t: number): number {
  let best = out.points[0]!;
  for (const p of out.points) {
    if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
  }
  return best.mid;
}

describe('buildTodayOutlook', () => {
  it('returns a flat curve at the fasting baseline when nothing is logged', () => {
    const out = buildTodayOutlook(makeInput());
    expect(out.points.length).toBeGreaterThan(20);
    expect(out.confidence).toBe('low');
    expect(out.anchored).toBe(false);
    expect(out.peak?.mid).toBeCloseTo(out.baseline, 0);
    expect(out.suggestCheckAt).toBeNull();
    for (const p of out.points) {
      expect(p.mid).toBeCloseTo(profile.fastingGlucose ?? 0, 0);
      expect(p.low).toBeLessThan(p.mid);
      expect(p.high).toBeGreaterThan(p.mid);
    }
  });

  it('rises after a meal and comes back down', () => {
    const meal: OutlookMeal = { name: 'Idli + sambar', at: dayStart + 11 * HOUR, carbsG: 60, gi: 60 };
    const out = buildTodayOutlook(makeInput({ meals: [meal] }));
    const before = midAt(out, dayStart + 10 * HOUR);
    const mealRow = out.meals[0]!;
    const peakT = meal.at + mealRow.timeToPeakMin * 60_000;
    const atPeak = midAt(out, peakT);
    const after = midAt(out, peakT + 3 * HOUR);
    expect(atPeak).toBeGreaterThan(before + 10);
    expect(after).toBeLessThan(atPeak);
    expect(out.confidence).toBe('medium');
    expect(mealRow.deltaMgDl).toBeGreaterThan(0);
  });

  it('a walk within 2 h after the meal lowers the predicted peak', () => {
    const meal: OutlookMeal = { name: 'Rice + dal', at: dayStart + 11 * HOUR, carbsG: 60, gi: 60 };
    const noWalk = buildTodayOutlook(makeInput({ meals: [meal] }));
    const withWalk = buildTodayOutlook(
      makeInput({ meals: [meal], activities: [{ type: 'walk', at: meal.at + 20 * 60_000, minutes: 30 }] }),
    );
    const peakNo = noWalk.meals[0]!.deltaMgDl;
    const peakWalk = withWalk.meals[0]!.deltaMgDl;
    expect(peakWalk).toBeLessThan(peakNo);
    expect(withWalk.meals[0]!.countedActivityMin).toBe(30);
    // The walk sits inside the meal window, so it must NOT also dip the baseline.
    expect(withWalk.activities[0]!.standalone).toBe(false);
  });

  it('a walk outside any meal window dips the curve after it ends', () => {
    const walk = { type: 'walk', at: dayStart + 8 * HOUR, minutes: 40 };
    const out = buildTodayOutlook(makeInput({ activities: [walk] }));
    expect(out.activities[0]!.standalone).toBe(true);
    const before = midAt(out, walk.at);
    const after = midAt(out, walk.at + walk.minutes * 60_000 + 45 * 60_000);
    expect(after).toBeLessThan(before);
    expect(before).toBeCloseTo(out.baseline, 0);
  });

  it('anchors to today’s reading and reports the offset', () => {
    const meal: OutlookMeal = { name: 'Dosa', at: dayStart + 11 * HOUR, carbsG: 45, gi: 66 };
    const reading = { at: dayStart + 12 * HOUR, value: 150 };
    const out = buildTodayOutlook(makeInput({ meals: [meal], latestReading: reading, isPrior: false }));
    expect(out.anchored).toBe(true);
    expect(out.confidence).toBe('high');
    expect(out.anchorOffsetMgDl).toBeGreaterThan(0);
    expect(midAt(out, reading.at)).toBeCloseTo(150, 0);
  });

  it('never lets a wild reading move the curve by more than 60 mg/dL', () => {
    const reading = { at: now - 30 * 60_000, value: 400 };
    const out = buildTodayOutlook(makeInput({ latestReading: reading }));
    expect(Math.abs(out.anchorOffsetMgDl)).toBeLessThanOrEqual(60);
  });

  it('nudges a check at the peak of a meaningful upcoming meal', () => {
    const mealAt = now - 30 * 60_000; // just eaten
    const meal: OutlookMeal = { name: 'Chapati + sabzi', at: mealAt, carbsG: 55, gi: 55 };
    const out = buildTodayOutlook(makeInput({ meals: [meal] }));
    const mealRow = out.meals[0]!;
    expect(out.suggestCheckAt).toBe(mealAt + mealRow.timeToPeakMin * 60_000);
  });

  it('does not nudge when the only meal peaked long ago', () => {
    const meal: OutlookMeal = { name: 'Poha', at: dayStart + 7 * HOUR, carbsG: 40, gi: 60 };
    const out = buildTodayOutlook(makeInput({ meals: [meal] }));
    expect(out.suggestCheckAt).toBeNull();
  });

  it('widens the band into the future and with the prior sensitivity', () => {
    const meal: OutlookMeal = { name: 'Rice', at: dayStart + 11 * HOUR, carbsG: 70, gi: 70 };
    const priorOut = buildTodayOutlook(makeInput({ meals: [meal] }));
    const learnedOut = buildTodayOutlook(
      makeInput({ meals: [meal], sensitivity: 1.0, isPrior: false }),
    );
    const widthAt = (o: ReturnType<typeof buildTodayOutlook>, t: number) => {
      const p = o.points.find((x) => x.t === t)!;
      return p.high - p.low;
    };
    const far = now + 3 * HOUR;
    expect(widthAt(priorOut, far)).toBeGreaterThan(widthAt(priorOut, now));
    expect(widthAt(priorOut, far)).toBeGreaterThan(widthAt(learnedOut, far));
  });

  it('the what-if walk lowers the rest of the day', () => {
    const plain = buildTodayOutlook(makeInput());
    const withWalk = buildTodayOutlook(makeInput({ extraWalkMin: 30 }));
    const later = now + 90 * 60_000;
    expect(midAt(withWalk, later)).toBeLessThan(midAt(plain, later));
  });

  it('clamps the curve into a physiological range', () => {
    const out = buildTodayOutlook(
      makeInput({
        profile: { ...profile, fastingGlucose: 380 },
        meals: [{ name: 'Big meal', at: now, carbsG: 150, gi: 90 }],
      }),
    );
    for (const p of out.points) {
      expect(p.mid).toBeLessThanOrEqual(400);
      expect(p.mid).toBeGreaterThanOrEqual(60);
    }
  });
});
