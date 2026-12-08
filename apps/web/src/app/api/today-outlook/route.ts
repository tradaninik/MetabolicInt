// P9-b (today outlook) + P9-c (adaptive testing): GET /api/today-outlook
// Returns the RAW inputs for the intraday glucose estimate — today's meals
// (clustered from food entries), today's activities, last night's sleep, the
// latest reading, the profile and the learned/prior sensitivity. The curve
// itself is computed client-side by the pure engine so the "+15 min walk"
// what-if re-renders instantly with zero extra requests.
// P9-c adds the inputs the adaptive testing card needs: hypo-risk meds
// (names only), the month's readings (count / lows / today's list), the
// latest HbA1c and where we are in the calendar month.
import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { hypoRiskMeds, priorSensitivity, type UserProfile } from '@mi/engine';
import { istDayBounds } from '@/lib/dashboard-stamp';

export const dynamic = 'force-dynamic';

/** Consecutive entries closer than this belong to one meal (same rule as /log Repeat mode). */
const CLUSTER_GAP_MS = 30 * 60_000;

interface MealRow {
  name: string;
  at: number;
  carbsG: number;
  gi: number;
}

interface ActivityRow {
  type: string;
  at: number;
  minutes: number;
}

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const now = Date.now();
  const day = istDayBounds(now);

  // IST calendar-month math for the reading budget (P9-c).
  const istDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(now));
  const [yStr, mStr, dStr] = istDate.split('-');
  const monthStart = Date.parse(`${yStr}-${mStr}-01T00:00:00+05:30`);
  const daysInMonth = new Date(Date.UTC(Number(yStr), Number(mStr), 0)).getUTCDate();
  const monthToDateDays = Number(dStr) || 1;
  const readingsSince = Math.min(monthStart, now - 14 * 86_400_000);

  const [user, entries, activities, sleep, reading, medRows, a1cLab, monthReadings] =
    await Promise.all([
    prisma.user.findUnique({
      where: { id: session.user.id },
      include: { learnedModel: { select: { sensitivityMgDlPerGCarb: true, isPrior: true } } },
    }),
    prisma.foodEntry.findMany({
      where: { userId: session.user.id, loggedAt: { gte: new Date(day.start), lte: new Date(day.end) } },
      include: { food: { select: { name: true, gi: true } } },
      orderBy: { loggedAt: 'asc' },
    }),
    prisma.activityEntry.findMany({
      where: { userId: session.user.id, at: { gte: new Date(day.start) } },
      orderBy: { at: 'asc' },
    }),
    prisma.sleepEntry.findFirst({
      where: { userId: session.user.id, wokeAt: { gte: new Date(now - 36 * 3_600_000) } },
      orderBy: { wokeAt: 'desc' },
    }),
    prisma.glucoseReading.findFirst({
      where: { userId: session.user.id, takenAt: { gte: new Date(day.start) } },
      orderBy: { takenAt: 'desc' },
    }),
    // P9-c: active med names (never doses) for hypo-risk classification.
    prisma.medication.findMany({
      where: { userId: session.user.id, isActive: true },
      select: { name: true },
    }),
    // P9-c: latest HbA1c from labs, falling back to the onboarding value.
    prisma.lab.findFirst({
      where: { userId: session.user.id, testType: 'hba1c' },
      orderBy: { performedAt: 'desc' },
      select: { a1cPercent: true, value: true, unit: true },
    }),
    // P9-c: readings since the month started (or 14 days back, whichever is
    // further) — feeds the monthly count, the low tally and today's list.
    prisma.glucoseReading.findMany({
      where: { userId: session.user.id, takenAt: { gte: new Date(readingsSince) } },
      orderBy: { takenAt: 'asc' },
      select: { takenAt: true, value: true },
    }),
  ]);

  if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 });

  const profile: UserProfile = {
    age: user.age ?? 40,
    gender: (user.gender as UserProfile['gender']) || 'other',
    heightCm: user.heightCm ?? 170,
    weightKg: user.weightKg ?? 70,
    activityLevel: (user.activityLevel as UserProfile['activityLevel']) || 'light',
    region: (user.region as UserProfile['region']) || 'global',
  };
  if (user.hba1c != null) profile.hba1c = user.hba1c;
  if (user.fastingGlucose != null) profile.fastingGlucose = user.fastingGlucose;
  if (user.hba1c != null) profile.diabetic = user.hba1c >= 6.5;

  // Cluster the day's entries into meals (gap rule, same as Repeat mode),
  // then collapse each meal to one row: summed carbs + a carb-weighted GI.
  const meals: MealRow[] = [];
  let cluster: { name: string; at: number; carbsG: number; giWeighted: number }[] = [];
  const flush = () => {
    if (cluster.length === 0) return;
    const carbsG = cluster.reduce((s, c) => s + c.carbsG, 0);
    const gi = carbsG > 0 ? cluster.reduce((s, c) => s + c.giWeighted * c.carbsG, 0) / carbsG : 55;
    const names = cluster.map((c) => c.name);
    meals.push({
      name:
        names.length <= 2
          ? names.join(' + ')
          : `${names[0]} + ${names[1]} +${names.length - 2} more`,
      at: cluster[0]!.at,
      carbsG: Math.round(carbsG * 10) / 10,
      gi: Math.round(gi),
    });
    cluster = [];
  };
  for (const e of entries) {
    const at = e.loggedAt.getTime();
    const last = cluster[cluster.length - 1];
    if (last && at - last.at > CLUSTER_GAP_MS) flush();
    cluster.push({
      name: e.food.name,
      at,
      carbsG: e.carbsG,
      giWeighted: e.food.gi > 0 ? e.food.gi : 55,
    });
  }
  flush();

  const sensitivity = user.learnedModel?.sensitivityMgDlPerGCarb ?? priorSensitivity(profile);
  const isPrior = user.learnedModel?.isPrior ?? true;

  // P9-c: hypo-risk meds from BOTH sources — the onboarding tokens
  // (user.medications JSON) and the adherence-tracked Medication rows.
  let profileMedTokens: string[] = [];
  try {
    const parsed = JSON.parse(user.medications ?? '[]');
    if (Array.isArray(parsed)) profileMedTokens = parsed.map((m) => String(m));
  } catch {
    profileMedTokens = [];
  }
  const meds = hypoRiskMeds([...profileMedTokens, ...medRows.map((m) => m.name)]);

  let hba1c: number | null = user.hba1c ?? null;
  if (a1cLab) {
    const labA1c = a1cLab.a1cPercent ?? (a1cLab.unit === '%' ? a1cLab.value : null);
    if (labA1c != null) hba1c = labA1c;
  }

  const readingRows = monthReadings.map((r) => ({ at: r.takenAt.getTime(), value: r.value }));
  const todayReadings = readingRows.filter((r) => r.at >= day.start);
  const monthCount = readingRows.filter((r) => r.at >= monthStart).length;
  const recentLows = readingRows.filter(
    (r) => r.at >= now - 14 * 86_400_000 && r.value <= 70,
  ).length;

  return NextResponse.json({
    profile: {
      fastingGlucose: profile.fastingGlucose ?? null,
      diabetic: profile.diabetic ?? null,
    },
    sensitivity,
    isPrior,
    meals,
    activities: activities.map((a): ActivityRow => ({
      type: a.type,
      at: a.at.getTime(),
      minutes: a.durationMin,
    })),
    sleepHoursPrior: sleep?.hours ?? null,
    latestReading: reading ? { at: reading.takenAt.getTime(), value: reading.value } : null,
    // P9-c: adaptive-testing inputs
    meds,
    readings: {
      today: todayReadings,
      monthCount,
      recentLows,
    },
    hba1c,
    month: { daysInMonth, monthToDateDays },
    now,
    dayStart: day.start,
  });
}
