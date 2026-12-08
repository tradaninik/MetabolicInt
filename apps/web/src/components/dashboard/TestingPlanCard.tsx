'use client';

// P9-c (adaptive testing): "Testing plan".
// The research-backed answer to "how often should I prick my finger?":
// a reading is worth ₹23 and a fingertip only when it can change a decision.
// This card combines today's outlook (meals + movement + sleep → the band)
// with meds, recent readings and HbA1c into:
//   1. a decision — "no reading needed right now" / "check around 5:45 pm" /
//      "check now" — always naming the decision it would actually change;
//   2. the monthly reading budget vs the classic 2/day habit
//      (₹1,380/month at 2 fingersticks/day → ₹23/strip);
//   3. the tiered ladder — Observe ₹0 / Confirm / Pulse / Intensive — with
//      step-up and step-down triggers, and the recommended rung highlighted.
//
// Honesty rules (same discipline as the rest of the app):
//  - "estimate" is always an estimate, never a measurement;
//  - the footer states plainly that no camera can measure glucose, and that
//    cuffless phone BP is not diagnostic;
//  - insulin/sulfonylurea users get a low-blood-sugar caution, never a dose
//    hint.

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ADAPTIVE_TESTING_PRINCIPLE,
  CUFFLESS_BP_LIMIT,
  FINGERSTICK_COST_INR,
  NO_CAMERA_GLUCOSE_CLAIM,
  TESTING_TIERS,
  buildTodayOutlook,
  computeReadingBudget,
  deriveTestingDecision,
  recommendTier,
  type TestingDecision,
} from '@mi/engine';

interface OutlookInputs {
  profile: { fastingGlucose: number | null; diabetic: boolean | null };
  sensitivity: number;
  isPrior: boolean;
  meals: { name: string; at: number; carbsG: number; gi: number }[];
  activities: { type: string; at: number; minutes: number }[];
  sleepHoursPrior: number | null;
  latestReading: { at: number; value: number } | null;
  meds: { insulin: boolean; sulfonylurea: boolean };
  readings: {
    today: { at: number; value: number }[];
    monthCount: number;
    recentLows: number;
  };
  hba1c: number | null;
  month: { daysInMonth: number; monthToDateDays: number };
  now: number;
  dayStart: number;
}

function istClock(t: number): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(new Date(t));
}

function inr(n: number): string {
  return `₹${n.toLocaleString('en-IN')}`;
}

const SEVERITY_STYLE: Record<
  TestingDecision['severity'],
  { border: string; bg: string; title: string }
> = {
  urgent: {
    border: 'border-l-red-500',
    bg: 'bg-red-50 dark:bg-red-950/30',
    title: 'text-red-700 dark:text-red-300',
  },
  attention: {
    border: 'border-l-amber-500',
    bg: 'bg-amber-50 dark:bg-amber-950/30',
    title: 'text-amber-700 dark:text-amber-300',
  },
  info: {
    border: 'border-l-brand-500',
    bg: 'bg-brand-50 dark:bg-brand-950/30',
    title: 'text-brand-700 dark:text-brand-300',
  },
};

export default function TestingPlanCard() {
  const [inputs, setInputs] = useState<OutlookInputs | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    fetch('/api/today-outlook')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('failed'))))
      .then((d: OutlookInputs) => {
        if (d && typeof d.now === 'number' && d.readings) {
          setInputs(d);
          setFailed(false);
        }
      })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => {
    load();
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

  const model = useMemo(() => {
    if (!inputs) return null;
    const outlook = buildTodayOutlook({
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
    const decision = deriveTestingDecision({
      now: inputs.now,
      outlook,
      meds: inputs.meds,
      readings: inputs.readings,
      hba1c: inputs.hba1c,
      formatTime: istClock,
    });
    const budget = computeReadingBudget(
      inputs.readings.monthCount,
      inputs.month.monthToDateDays,
      inputs.month.daysInMonth,
    );
    const tier = recommendTier({
      insulin: inputs.meds.insulin,
      sulfonylurea: inputs.meds.sulfonylurea,
      hba1c: inputs.hba1c,
    });
    return { decision, budget, tier };
  }, [inputs]);

  if (failed) return null;
  if (!inputs || !model) {
    return (
      <section className="mt-4 rounded-2xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-950">
        <h2 className="text-sm font-semibold">Testing plan</h2>
        <p className="mt-1 text-sm text-neutral-500">Deciding whether today needs a reading…</p>
      </section>
    );
  }

  const { decision, budget, tier } = model;
  const sev = SEVERITY_STYLE[decision.severity];
  const needsAction = decision.action === 'TEST_NOW' || decision.action === 'VERIFY_TREND';

  return (
    <section className="mt-4 rounded-2xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-950">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">Testing plan</h2>
          <p className="text-xs text-neutral-500">
            {ADAPTIVE_TESTING_PRINCIPLE} — decided from today&apos;s outlook, your medicines and
            your recent readings.
          </p>
        </div>
        <span className="rounded-full bg-brand-100 px-2 py-0.5 text-[10px] font-semibold text-brand-700 dark:bg-brand-900/40 dark:text-brand-300">
          RUNG: {tier.tier.name.toUpperCase()}
        </span>
      </div>

      {/* 1. The decision */}
      <div className={`rounded-xl border-l-4 p-4 ${sev.border} ${sev.bg}`}>
        <h3 className={`text-sm font-semibold ${sev.title}`}>{decision.headline}</h3>
        <p className="mt-1 text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
          {decision.reason}
        </p>
        {decision.changes && (
          <p className="mt-1 text-xs italic text-neutral-500 dark:text-neutral-400">
            It would change: {decision.changes}.
          </p>
        )}
        {needsAction && (
          <Link
            href="/glucose"
            className="mt-2 inline-block rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-700"
          >
            Log a reading now
          </Link>
        )}
        {decision.action === 'TEST_AT' && decision.at != null && (
          <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400">
            Aim for around <strong>{istClock(decision.at)}</strong> —{' '}
            <Link href="/glucose" className="font-medium text-brand-600 hover:underline">
              log it when the time comes
            </Link>
            .
          </p>
        )}
        {decision.action === 'NO_TEST' && (
          <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
            {decision.nextUsefulAt != null ? (
              <>
                Next moment worth a reading: around <strong>{istClock(decision.nextUsefulAt)}</strong> —{' '}
                {decision.nextUsefulWhy}.
              </>
            ) : (
              <>{decision.nextUsefulWhy}.</>
            )}
          </p>
        )}
      </div>

      {/* 2. The reading budget */}
      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl border border-neutral-200 p-2.5 dark:border-neutral-800">
          <div className="text-lg font-semibold">{budget.monthCount}</div>
          <div className="text-[10px] text-neutral-500">readings this month</div>
        </div>
        <div className="rounded-xl border border-neutral-200 p-2.5 dark:border-neutral-800">
          <div className="text-lg font-semibold">{budget.conventionalToDate}</div>
          <div className="text-[10px] text-neutral-500">a 2/day habit, by now</div>
        </div>
        <div className="rounded-xl border border-neutral-200 p-2.5 dark:border-neutral-800">
          <div className="text-lg font-semibold">{inr(budget.rupeesSavedToDate)}</div>
          <div className="text-[10px] text-neutral-500">saved on strips so far</div>
        </div>
      </div>
      <p className="mt-1.5 text-[11px] text-neutral-400 dark:text-neutral-500">
        At ₹{FINGERSTICK_COST_INR}/strip the classic 2/day habit runs about{' '}
        {inr(budget.projectedConventional * FINGERSTICK_COST_INR)} a month.
        Projected for you:{' '}
        {budget.projectedAdaptive > 0
          ? `${budget.projectedAdaptive} readings (~${inr(budget.rupeesSavedProjected)} saved)`
          : `no readings yet this month — the free layer is doing the work`}
        . HbA1c {inputs.hba1c != null ? `${inputs.hba1c.toFixed(1)}%` : 'not on file'}.
      </p>

      {/* 3. The tiered ladder */}
      <details className="mt-3 border-t border-neutral-100 pt-3 dark:border-neutral-900">
        <summary className="cursor-pointer text-sm font-medium">
          The testing ladder — what to spend, and when
        </summary>
        <p className="mt-2 text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
          Your rung: <strong>{tier.tier.name}</strong> — {tier.reason}
        </p>
        <div className="mt-2 space-y-2">
          {TESTING_TIERS.map((t) => (
            <div
              key={t.id}
              className={`rounded-xl border p-3 ${
                t.id === tier.tierId
                  ? 'border-brand-300 bg-brand-50/50 dark:border-brand-800 dark:bg-brand-950/20'
                  : 'border-neutral-200 dark:border-neutral-800'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <h4 className="text-sm font-medium">
                  {t.name}
                  <span className="ml-1.5 font-normal text-neutral-400">· {t.tagline}</span>
                </h4>
                <span className="text-xs font-medium text-neutral-500">{t.costLabel}</span>
              </div>
              <ul className="mt-1.5 space-y-0.5">
                {t.includes.map((inc, i) => (
                  <li key={i} className="text-[11px] text-neutral-600 dark:text-neutral-400">
                    • {inc}
                  </li>
                ))}
              </ul>
              <p className="mt-1.5 text-[11px] text-neutral-500 dark:text-neutral-500">
                <strong>Best for:</strong> {t.bestFor}
              </p>
              <p className="text-[11px] text-neutral-500 dark:text-neutral-500">
                <strong>Step up when:</strong> {t.stepUpWhen}
              </p>
              {t.stepDownWhen && (
                <p className="text-[11px] text-neutral-500 dark:text-neutral-500">
                  <strong>Step back down:</strong> {t.stepDownWhen}
                </p>
              )}
            </div>
          ))}
        </div>
      </details>

      <p className="mt-3 border-t border-neutral-100 pt-2 text-[11px] leading-relaxed text-neutral-400 dark:border-neutral-900 dark:text-neutral-500">
        {NO_CAMERA_GLUCOSE_CLAIM} {CUFFLESS_BP_LIMIT} Prices are India street figures (Dec 2026
        research review) and vary by city. Educational plan — not medical advice; your doctor&apos;s
        testing instructions always take precedence.
      </p>
    </section>
  );
}
