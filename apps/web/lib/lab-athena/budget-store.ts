import 'server-only';

import { prisma } from '@/lib/prisma';
import { parseSystemAdminEmails } from '@/lib/platform-access';
import {
  budgetState,
  monthStartUtc,
  resolveMonthlyLimit,
  type BudgetSnapshot,
} from '@/lib/lab-athena/budget';

const SETTINGS_ID = 'default';

export type BudgetPerson = {
  userId: string;
  name: string;
  email: string;
  spentUsd: number;
  overrideMonthlyUsd: number | null;
  unlimited: boolean;
  limitUsd: number | null;
  status: BudgetSnapshot['status'];
};

export async function loadDefaultMonthlyUsd(): Promise<number | null> {
  const row = await prisma.labAthenaBudget.findUnique({ where: { id: SETTINGS_ID } });
  return row?.defaultMonthlyUsd ?? null;
}

export async function loadUserBudget(userId: string, now = new Date()): Promise<BudgetSnapshot> {
  const [defaultMonthlyUsd, override, spentUsd] = await Promise.all([
    loadDefaultMonthlyUsd(),
    prisma.labAthenaUserBudget.findUnique({ where: { userId } }),
    monthSpendUsd(userId, now),
  ]);
  const limitUsd = resolveMonthlyLimit({
    defaultMonthlyUsd,
    overrideMonthlyUsd: override ? override.monthlyUsd : undefined,
    unlimited: override?.unlimited,
  });
  return budgetState(spentUsd, limitUsd, now);
}

export async function monthSpendUsd(userId: string, now = new Date()): Promise<number> {
  const rows = await prisma.labAthenaMessage.findMany({
    where: {
      role: 'assistant',
      costUsd: { not: null },
      createdAt: { gte: monthStartUtc(now) },
      chat: { ownerId: userId },
    },
    select: { costUsd: true },
  });
  return rows.reduce((sum: number, row: { costUsd: number | null }) => sum + (row.costUsd ?? 0), 0);
}

export async function saveDefaultMonthlyUsd(monthlyUsd: number | null): Promise<void> {
  await prisma.labAthenaBudget.upsert({
    where: { id: SETTINGS_ID },
    create: { id: SETTINGS_ID, defaultMonthlyUsd: monthlyUsd },
    update: { defaultMonthlyUsd: monthlyUsd },
  });
}

/** `inherit` apaga o limite próprio e a pessoa volta a seguir o geral. */
export async function saveUserBudget(
  userId: string,
  patch: { inherit: true } | { unlimited: true } | { monthlyUsd: number },
): Promise<void> {
  if ('inherit' in patch) {
    await prisma.labAthenaUserBudget.deleteMany({ where: { userId } });
    return;
  }
  const data =
    'unlimited' in patch
      ? { monthlyUsd: null, unlimited: true }
      : { monthlyUsd: patch.monthlyUsd, unlimited: false };
  await prisma.labAthenaUserBudget.upsert({
    where: { userId },
    create: { userId, ...data },
    update: data,
  });
}

export async function listBudgetPeople(now = new Date()): Promise<{ defaultMonthlyUsd: number | null; people: BudgetPerson[] }> {
  const [defaultMonthlyUsd, users, overrides] = await Promise.all([
    loadDefaultMonthlyUsd(),
    listLabUsers(),
    prisma.labAthenaUserBudget.findMany(),
  ]);
  const overrideByUser = new Map(overrides.map((row: { userId: string; monthlyUsd: number | null; unlimited: boolean }) => [row.userId, row]));
  const spend = await monthSpendByUser(
    users.map((user) => user.id),
    now,
  );

  const people = users
    .map((user) => {
      const override = overrideByUser.get(user.id);
      const limitUsd = resolveMonthlyLimit({
        defaultMonthlyUsd,
        overrideMonthlyUsd: override ? override.monthlyUsd : undefined,
        unlimited: override?.unlimited,
      });
      const spentUsd = spend.get(user.id) ?? 0;
      const snap = budgetState(spentUsd, limitUsd, now);
      return {
        userId: user.id,
        name: user.name || user.email,
        email: user.email,
        spentUsd: snap.spentUsd,
        overrideMonthlyUsd: override && !override.unlimited ? override.monthlyUsd : null,
        unlimited: !!override?.unlimited,
        limitUsd,
        status: snap.status,
      };
    })
    .sort((a, b) => b.spentUsd - a.spentUsd || a.name.localeCompare(b.name));

  return { defaultMonthlyUsd, people };
}

async function monthSpendByUser(userIds: string[], now: Date): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (!userIds.length) return map;
  const rows = await prisma.labAthenaMessage.findMany({
    where: {
      role: 'assistant',
      costUsd: { not: null },
      createdAt: { gte: monthStartUtc(now) },
      chat: { ownerId: { in: userIds } },
    },
    select: { costUsd: true, chat: { select: { ownerId: true } } },
  });
  for (const row of rows) {
    const ownerId = row.chat.ownerId;
    map.set(ownerId, (map.get(ownerId) ?? 0) + (row.costUsd ?? 0));
  }
  return map;
}

async function listLabUsers(): Promise<Array<{ id: string; name: string | null; email: string }>> {
  const adminEmails = parseSystemAdminEmails();
  const invites = await prisma.labInvite.findMany({
    where: { status: 'ACCEPTED' },
    select: { userId: true, email: true },
  });
  const ids = invites.map((invite: { userId: string | null }) => invite.userId).filter((id: string | null): id is string => !!id);
  const emails = [
    ...adminEmails,
    ...invites.map((invite: { email: string }) => invite.email.trim().toLowerCase()),
  ];
  return prisma.user.findMany({
    where: {
      OR: [{ id: { in: ids } }, { email: { in: emails, mode: 'insensitive' } }],
    },
    select: { id: true, name: true, email: true },
    orderBy: { email: 'asc' },
  });
}
