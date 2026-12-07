# Adaptive Testing Plan — MetabolicInt update (P9-c)

The R&D findings, turned into product. A new **"Testing plan"** card answers
the question the research ended on — *"how often should I actually prick my
finger?"* — with one rule: **take a reading only when it can change what you
do next.**

It appears on the **dashboard** (right under the Today Outlook card), on
**/predict**, and on **/glucose** — deliberately placed under the reading
logger, because the page that takes readings is where "you can skip the next
one" saves the most fingertips.

## What you get

**1. The decision — test or don't, and why**

- *"No reading needed right now — your estimate for the next 2 hours is
  105–135 mg/dL, your last reading (112, 2:10 pm) sits inside it, and nothing
  you would do in that window depends on a number."*
- A predicted **dip toward 70 mg/dL** within 3 hours (urgent if it crosses
  70; a caution 15 minutes before it if you're on insulin or a sulfonylurea
  or have had recent lows): *"The estimate brushes 76 mg/dL around 5:30 pm —
  one reading just before the dip is cheap insurance."*
- A **low on the books today** (≤ 70): *"Check again now… 15 g of fast
  carbs, rest, recheck in 15 minutes."* — the one truly urgent test.
- A **very high reading** (≥ 180): recheck in 15 minutes — one high can be a
  bad strip, two in a row are a pattern your doctor wants to know about.
- **Model drift** (your reading was 45+ mg/dL off the curve and dragged it):
  one more reading settles whether today's estimate deserves trust.
- **Calibration** (meals logged, no reading yet, sensitivity still the
  population guess): one optional reading at the predicted peak turns the
  guess into *your* number.
- Every suggested reading names **the decision it would change** — never
  "check because it's time".

**2. The reading budget, in rupees**

This month: `13 readings | 14 (a 2/day habit, by now) | ₹23 saved on strips`,
plus the projection — *"At ₹23/strip the classic 2/day habit runs about
₹1,426 a month. Projected for you: 58 readings (~₹92 saved). HbA1c 7.4%."*
(₹23/strip is derived from the research figure of ₹1,380/month at 2/day.)

**3. The tiered ladder — the research cost math, as a UI**

| Rung | Cost | What it is |
|---|---|---|
| Observe | ₹0/mo | Photo meal log, movement/sleep/med tracking, the outlook band |
| Confirm | ≈₹100–230/mo + one-time cuff | Quarterly HbA1c (₹300–700) + validated BP cuff (₹1,500–2,500) + decision-driven fingersticks |
| Pulse | ≈₹1,610/mo | 15-day Libre 2 Plus class sensor every quarter (≈₹4,830 each) |
| Intensive | ≈₹9,660/mo | Full-time CGM — usually a 2–4 week window, not a lifestyle |

Your rung is recommended from your meds + HbA1c (insulin → Pulse floor with
Intensive windows; sulfonylurea or HbA1c ≥ 7.5 → Pulse; 5.7–7.4 → Confirm;
normal → Observe; no HbA1c on file → "one ₹300–700 test grounds the whole
ladder"), with step-up **and step-down** triggers spelled out per rung.

**4. The honesty guardrails, test-enforced**

The card footer states: *no app or camera can measure blood glucose from
your face or a fingertip photo — none has cleared any regulator*; and
*phone-camera BP is not accurate enough to diagnose — confirm with a
validated cuff*. Six new copy-discipline tests scan the surfaces so no
future edit can quietly claim camera glucose.

## How it works

1. `GET /api/today-outlook` (the P9-b endpoint, now extended) also returns:
   hypo-risk meds from med **names only** (never doses — matched from both
   the onboarding tokens and the adherence-tracked `Medication` rows),
   this month's readings (count, lows in 14 days, today's list), the latest
   HbA1c from labs, and the IST calendar-month position.
2. `deriveTestingDecision()` in `packages/engine/src/testingStrategy.ts` —
   pure, deterministic, 39 unit tests — combines the outlook band with meds,
   readings and HbA1c into the priority-ordered decision above.
3. The decision is computed **in the browser** (the engine is pure TS), so
   it updates instantly with the meals-updated event and when the tab
   becomes visible — no extra requests.

## Verified

In this sandbox on a fresh clone of `tradaninik/MetabolicInt`: 0009 applied,
then 0010 applied cleanly, `tsc --noEmit` clean (web + engine), eslint clean,
**689 tests pass** (644 after P9-b + 45 new), `npm run build` green, and the
running dev app was checked end-to-end with the seeded demo account
(`demo@metabolic.dev` / `demo1234`): the NO_TEST path, the urgent
"Check again now" path after logging a 68 mg/dL reading, the budget math
(₹1,426/month conventional), the ladder rendering with all four rungs and
the recommended rung highlighted, and the honesty footer.

## Apply it

From the repo root (Windows PowerShell or any shell with git), **after
applying P9-b**:

```
powershell -ExecutionPolicy Bypass -File Apply-AdaptiveTesting.ps1
```

or directly:

```
git apply 0010-p9c-adaptive-testing.patch
```

No new npm dependencies. No database migration. To undo:
`git checkout -- .` and delete the 4 new files listed in the apply script.
