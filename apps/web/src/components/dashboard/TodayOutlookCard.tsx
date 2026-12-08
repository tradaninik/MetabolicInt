'use client';

// P9-b (today outlook): "Today's glucose outlook".
// A prediction dashboard card: given today's meals, walks/exercise, sleep and
// the latest reading, the pure engine estimates the glucose RANGE for the rest
// of the day (band = uncertainty), names the drivers in plain words, suggests
// the single best moment to confirm with a reading, and offers a "+15 min
// walk now" what-if that re-renders instantly (curve is computed locally).
//
// Honesty rules (same as everywhere in this app):
//  - it always says "estimate", never "prediction of your sugar";
//  - the band and the confidence level (low/medium/high) are always visible;
//  - the anchor reading is shown as a dot, not hidden inside the model.

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Area, ComposedChart, Line, ReferenceArea, ReferenceLine,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { buildTodayOutlook, type TodayOutlook } from '@mi/engine';

interface OutlookInputs {
  profile: { fastingGlucose: number | null; diabetic: boolean | null };
  sensitivity: number;
  isPrior: boolean;
  meals: { name: string; at: number; carbsG: number; gi: number }[];
  activities: { type: string; at: number; minutes: number }[];
  sleepHoursPrior: number | null;
  latestReading: { at: number; value: number } | null;
  now: number;
  dayStart: number;
}

const HOUR_MS = 3_600_000;

function istClock(t: number): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(new Date(t));
}

function istAxisHour(t: number): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: true,
  }).format(new Date(t));
}

function activityLabel(type: string): string {
  const t = type.toLowerCase();
  if (t === 'walk') return 'Walk';
  if (t === 'strength' || t === 'gym') return 'Exercise';
  if (t === 'yoga') return 'Yoga';
  if (t === 'run') return 'Run';
  if (t === 'cycle') return 'Cycling';
  if (t === 'swim') return 'Swim';
  return type ? type[0]!.toUpperCase() + type.slice(1) : 'Activity';
}

export default function TodayOutlookCard() {
  const [inputs, setInputs] = useState<OutlookInputs | null>(null);
  const [failed, setFailed] = useState(false);
  const [extraWalk, setExtraWalk] = useState(false);

  const load = useCallback(() => {
    fetch('/api/today-outlook')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('failed'))))
      .then((d: OutlookInputs) => {
        if (d && typeof d.now === 'number') {
          setInputs(d);
          setFailed(false);
        }
      })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => {
    load();
    // /log saves dispatch 'meals-updated' on the same tab; QuickAdd uses
    // router.refresh(), so refetch when the tab becomes visible again.
    window.addEventListener('meals-updated', load);
    const onVisible = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('meals-updated', load);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  const base = useMemo(() => {
    if (!inputs) return null;
    return buildTodayOutlook({
      profile: {
        age: 40,
        gender: 'other',
        heightCm: 170,
        weightKg: 70,
        activityLevel: 'light',
        region: 'global',
        fastingGlucose: inputs.profile.fastingGlucose ?? undefined,
        diabetic: inputs.profile.diabetic ?? undefined,
      },
      sensitivity: inputs.sensitivity,
      isPrior: inputs.isPrior,
      meals: inputs.meals,
      activities: inputs.activities,
      sleepHoursPrior: inputs.sleepHoursPrior ?? undefined,
      latestReading: inputs.latestReading,
      now: inputs.now,
      dayStart: inputs.dayStart,
      extraWalkMin: 0,
    });
  }, [inputs]);

  const whatIf = useMemo(() => {
    if (!inputs) return null;
    return buildTodayOutlook({
      profile: {
        age: 40,
        gender: 'other',
        heightCm: 170,
        weightKg: 70,
        activityLevel: 'light',
        region: 'global',
        fastingGlucose: inputs.profile.fastingGlucose ?? undefined,
        diabetic: inputs.profile.diabetic ?? undefined,
      },
      sensitivity: inputs.sensitivity,
      isPrior: inputs.isPrior,
      meals: inputs.meals,
      activities: inputs.activities,
      sleepHoursPrior: inputs.sleepHoursPrior ?? undefined,
      latestReading: inputs.latestReading,
      now: inputs.now,
      dayStart: inputs.dayStart,
      extraWalkMin: 15,
    });
  }, [inputs]);

  if (failed) return null;
  if (!inputs || !base) {
    return (
      <section className="mt-4 rounded-2xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-950">
        <h2 className="text-sm font-semibold">Today&apos;s glucose outlook</h2>
        <p className="mt-1 text-sm text-neutral-500">Loading today&apos;s meals and activity…</p>
      </section>
    );
  }

  const rows = base.points.map((p) => ({
    t: p.t,
    mid: p.mid,
    band: [p.low, p.high] as [number, number],
    reading:
      inputs.latestReading && Math.abs(p.t - inputs.latestReading.at) < 8 * 60_000
        ? inputs.latestReading.value
        : undefined,
    whatIfMid: whatIf?.points.find((w) => w.t === p.t)?.mid,
  }));

  const axisStart = base.points[0]!.t;
  const axisEnd = base.points[base.points.length - 1]!.t;
  const hourTicks: number[] = [];
  for (let t = axisStart; t <= axisEnd; t += 2 * HOUR_MS) hourTicks.push(t);

  const totalActivityMin = inputs.activities.reduce((s, a) => s + a.minutes, 0);
  const range = base.next2h;
  const wiRange = whatIf?.next2h;
  const walkDelta =
    wiRange && range ? Math.round(((wiRange.low + wiRange.high) - (range.low + range.high)) / 2) : 0;

  const summary = buildSummary(inputs, base, totalActivityMin);
  const conf = base.confidence;

  return (
    <section className="mt-4 rounded-2xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-950">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">Today&apos;s glucose outlook</h2>
          <p className="text-xs text-neutral-500">
            an estimate from your meals, movement, sleep{base.anchored ? ' and latest reading' : ''} — not a measurement
          </p>
        </div>
        <span
          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
            conf === 'high'
              ? 'bg-brand-100 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300'
              : conf === 'medium'
                ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                : 'bg-neutral-100 text-neutral-500 dark:bg-neutral-900'
          }`}
          title={conf === 'high' ? 'learned sensitivity + a reading today' : conf === 'medium' ? 'meals logged, prior sensitivity' : 'nothing logged yet'}
        >
          {conf.toUpperCase()} CONFIDENCE
        </span>
      </div>

      <p className="text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">{summary}</p>

      <div className="mt-3">
        <ResponsiveContainer width="100%" height={210}>
          <ComposedChart data={rows} margin={{ top: 8, right: 12, left: -8, bottom: 0 }}>
            <ReferenceArea y1={70} y2={140} fill="#16b077" fillOpacity={0.06} />
            <ReferenceLine
              y={140}
              stroke="#f59e0b"
              strokeDasharray="4 4"
              strokeOpacity={0.6}
              label={{ value: 'target ceiling 140', position: 'insideTopRight', fontSize: 10, fill: '#b45309' }}
            />
            <ReferenceLine x={inputs.now} stroke="#94a3b8" strokeDasharray="3 3" label={{ value: 'now', position: 'top', fontSize: 10, fill: '#64748b' }} />
            <XAxis
              dataKey="t"
              type="number"
              domain={[axisStart, axisEnd]}
              ticks={hourTicks}
              tickFormatter={(t: number) => istAxisHour(t)}
              tick={{ fontSize: 11, fill: '#888' }}
            />
            <YAxis domain={[60, 220]} tick={{ fontSize: 11, fill: '#888' }} />
            <Tooltip content={<OutlookTooltip />} cursor={{ stroke: '#ccc', strokeDasharray: '3 3' }} />
            <Area type="monotone" dataKey="band" stroke="none" fill="#3fcb93" fillOpacity={0.18} isAnimationActive={false} />
            <Line type="monotone" dataKey="mid" stroke="#16b077" strokeWidth={2} dot={false} isAnimationActive={false} />
            {extraWalk && (
              <Line type="monotone" dataKey="whatIfMid" stroke="#0ea5e9" strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
            )}
            <Line
              type="monotone"
              dataKey="reading"
              stroke="none"
              dot={{ r: 3.5, fill: '#f59e0b', stroke: '#f59e0b' }}
              connectNulls={false}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      {/* Drivers — plain words, the exact inputs behind the curve. */}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {base.meals.map((m, i) => (
          <span
            key={`m-${i}`}
            className="rounded-full border border-brand-200 bg-brand-50 px-2.5 py-1 text-[11px] text-brand-800 dark:border-brand-800 dark:bg-brand-950/40 dark:text-brand-300"
            title={`estimate +${Math.round(m.deltaMgDl)} mg/dL · peaks ~${istClock(m.at + m.timeToPeakMin * 60_000)}${m.countedActivityMin ? ` · ${m.countedActivityMin} min activity counted` : ''}`}
          >
            {m.name} · {Math.round(m.carbsG)} g carbs · {istClock(m.at)}
          </span>
        ))}
        {base.activities.map((a, i) => (
          <span
            key={`a-${i}`}
            className="rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] text-sky-800 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-300"
            title={a.standalone ? 'lowers your baseline for a while after it ends' : 'counted against the meal before it'}
          >
            {activityLabel(a.type)} {Math.round(a.minutes)} min · {istClock(a.at)}
          </span>
        ))}
        {inputs.sleepHoursPrior != null && (
          <span className="rounded-full border border-neutral-200 bg-neutral-50 px-2.5 py-1 text-[11px] text-neutral-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-400">
            {inputs.sleepHoursPrior} h sleep
          </span>
        )}
        {inputs.latestReading && (
          <span
            className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
            title="the curve is anchored to this reading"
          >
            reading {Math.round(inputs.latestReading.value)} mg/dL · {istClock(inputs.latestReading.at)}
          </span>
        )}
        {base.meals.length === 0 && base.activities.length === 0 && (
          <span className="text-[11px] text-neutral-400">nothing logged yet today</span>
        )}
      </div>

      {/* Check nudge + what-if. */}
      <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-neutral-100 pt-3 dark:border-neutral-900">
        {base.suggestCheckAt != null ? (
          <p className="text-xs text-neutral-600 dark:text-neutral-400">
            Good moment to confirm with a reading: <strong>around {istClock(base.suggestCheckAt)}</strong>
            {' '}· <Link href="/glucose" className="font-medium text-brand-600 hover:underline">log a reading</Link>
          </p>
        ) : (
          <p className="text-xs text-neutral-400">
            No check needed right now — the curve says steady.
          </p>
        )}
        <button
          type="button"
          onClick={() => setExtraWalk((v) => !v)}
          aria-pressed={extraWalk}
          className={`ml-auto rounded-full border px-3 py-1.5 text-xs font-medium transition ${
            extraWalk
              ? 'border-sky-500 bg-sky-50 text-sky-700 dark:border-sky-500 dark:bg-sky-950/40 dark:text-sky-300'
              : 'border-neutral-200 text-neutral-600 hover:border-sky-300 dark:border-neutral-700 dark:text-neutral-300'
          }`}
        >
          {extraWalk ? 'what-if shown' : '+ what if I walk 15 min now?'}
        </button>
      </div>
      {extraWalk && walkDelta !== 0 && (
        <p className="mt-1 text-xs text-sky-700 dark:text-sky-300">
          15 minutes of walking now: roughly {walkDelta > 0 ? '+' : '−'}{Math.abs(walkDelta)} mg/dL
          {' '}off the next 2 hours ({wiRange ? `${Math.round(wiRange.low)}–${Math.round(wiRange.high)}` : ''} vs {Math.round(range.low)}–{Math.round(range.high)} mg/dL).
        </p>
      )}

      <p className="mt-2 text-[11px] leading-relaxed text-neutral-400 dark:text-neutral-500">
        {base.basis}. Educational estimate — not medical advice; confirm with a reading before acting on it.
      </p>
    </section>
  );
}

/** The one-sentence plain-English summary shown above the chart. */
function buildSummary(inputs: OutlookInputs, out: TodayOutlook, totalActivityMin: number): string {
  const meals = out.meals;
  const r = out.next2h;
  const band = `${Math.round(r.low)}–${Math.round(r.high)} mg/dL`;
  if (meals.length === 0 && totalActivityMin === 0) {
    return 'Nothing logged yet today. Log a meal or a walk and this becomes your expected glucose range for the rest of the day.';
  }
  const mealPart =
    meals.length === 0
      ? 'no meals logged yet'
      : meals.length === 1
        ? 'one meal logged'
        : `${meals.length} meals logged`;
  const movePart =
    totalActivityMin === 0
      ? 'no movement logged yet'
      : `${totalActivityMin} minutes of movement today`;
  const anchorPart = out.anchored ? ', anchored to your latest reading' : '';
  return `With ${mealPart} and ${movePart}${anchorPart}, your glucose is likely ${band} over the next 2 hours.`;
}

function OutlookTooltip({
  active, payload,
}: {
  active?: boolean;
  payload?: { payload: { t: number; mid: number; band: [number, number]; reading?: number; whatIfMid?: number } }[];
}) {
  if (!active || !payload?.length) return null;
  const p = payload[0]!.payload;
  return (
    <div className="max-w-[240px] rounded-lg border border-neutral-700 bg-neutral-900/95 px-3 py-2 text-xs text-white shadow-lg">
      <p className="font-medium">{istClock(p.t)} · likely {Math.round(p.mid)} mg/dL</p>
      <p className="mt-0.5 text-neutral-400">range {Math.round(p.band[0])}–{Math.round(p.band[1])} mg/dL (estimate)</p>
      {p.reading !== undefined && (
        <p className="mt-0.5 text-amber-400">your reading: {Math.round(p.reading)} mg/dL</p>
      )}
      {p.whatIfMid !== undefined && (
        <p className="mt-0.5 text-sky-400">with the walk: ~{Math.round(p.whatIfMid)} mg/dL</p>
      )}
    </div>
  );
}
