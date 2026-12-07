# Today's Glucose Outlook — MetabolicInt update (P9-b)

Yes — the prediction dashboard idea is useful, and it is now built:
**"Today you walked 30 minutes, exercised an hour and ate your meals —
your glucose is likely 105–135 mg/dL over the next 2 hours."**
…shown as a band, with the drivers named, and the one best moment to
confirm it with a real reading.

## What you get

A new card on the **dashboard** (right under Quick Add) and at the top of
**/predict**:

- **One plain-English sentence**: meals + movement + sleep + latest reading →
  an expected glucose **range** for the next 2 hours (never a single number).
- **A 12-hour curve with an uncertainty band** (05:00–23:00 IST). The band
  widens with the meal stack, with distance into the future, and while the
  sensitivity is still the population prior instead of your own fit.
- **Driver chips**: each meal (carbs, time, estimated rise, peak time), each
  walk/exercise, sleep hours, and the anchor reading.
- **"Good moment to confirm with a reading"**: the predicted peak of the last
  meaningful meal (≥20 g carbs), with a one-tap link to /glucose.
- **"+ what if I walk 15 min now?"**: instantly redraws the curve client-side
  (the engine is pure TS) and shows the mg/dL difference for the next 2 hours.
- **A confidence badge** (LOW / MEDIUM / HIGH) and a basis line such as
  "2 meals · 1 activity · sensitivity 2.60 mg/dL per g carb (population prior)".

Honesty rules kept: it always says *estimate*, never claims to measure
anything, and the anchor reading is drawn as a dot instead of being hidden
inside the model.

## How it works

1. `GET /api/today-outlook` returns raw inputs only: today's meals
   (food entries clustered with the same 30-minute gap rule as /log Repeat
   mode, carb-weighted GI), today's activities, last night's sleep, the
   latest reading today, profile and learned/prior sensitivity.
2. `buildTodayOutlook()` in `packages/engine/src/todayOutlook.ts` — pure,
   deterministic, unit-tested (11 tests) — computes:
   `baseline + Σ meal spikes (estimateGlucoseSpike, activity-aware)
   + Σ standalone activity dips ± reading anchor offset`.
   A walk within 2 h after a meal is counted inside that meal's spike and is
   deliberately NOT applied twice to the baseline.
3. The curve is computed **in the browser**, so the what-if walk toggle
   re-renders with zero extra requests.

## Also fixed (these were breaking `tsc` / `npm run build` on main)

- `api/intelligence/route.ts` — `fiberG: null` → `undefined` (type error).
- `api/intelligence/survey/route.ts` — `v` used as a type → `T[number]`;
  and `sanitizeSurveyAnswers` was an invalid extra export from a route file
  (Next.js rejects the build for this).
- `IntelligenceSection.tsx` — two unescaped apostrophes (ESLint error).

## Apply it

From the repo root (Windows PowerShell or any shell with git):

```
powershell -ExecutionPolicy Bypass -File Apply-TodayOutlook.ps1
```

or directly:

```
git apply 0009-p9b-today-outlook.patch
```

No new npm dependencies. Then verify like the commit gate does:

```
npm test     # 644 tests, includes 11 new outlook tests
npm run build
npm run dev  # login -> dashboard or /predict
```

To undo: `git checkout -- .` plus delete the 4 new files listed in the
apply script.

## Files

| File | Change |
|---|---|
| `packages/engine/src/todayOutlook.ts` | NEW — pure intraday estimate |
| `packages/engine/src/todayOutlook.test.ts` | NEW — 11 unit tests |
| `apps/web/src/app/api/today-outlook/route.ts` | NEW — inputs endpoint |
| `apps/web/src/components/dashboard/TodayOutlookCard.tsx` | NEW — the card |
| `apps/web/src/app/dashboard/page.tsx` | mounts the card |
| `apps/web/src/app/predict/page.tsx` | mounts the card |
| `packages/engine/src/index.ts` | exports the new module |
| 3 files listed above | pre-existing build blockers fixed |

Verified in this sandbox on a fresh clone of `tradaninik/MetabolicInt`:
patch applies cleanly, `tsc --noEmit` clean, 53 test files / 644 tests pass,
`npm run build` green, dev server renders the card with the seeded demo data
(login `demo@metabolic.dev` / `demo1234`).
