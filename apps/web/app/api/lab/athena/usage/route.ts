export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { requireLabAccessForSession } from '@/lib/lab/access';
import { isAutoModel } from '@/lib/lab-athena/models';
import { buildUsageReport, USAGE_BASELINE_MODEL, type UsageRow } from '@/lib/lab-athena/usage-report';
import { prisma } from '@/lib/prisma';

const ALLOWED_DAYS = [7, 30, 90];

export async function GET(req: Request) {
  const user = await requireLabAccessForSession();
  if (!user) return NextResponse.json({ error: 'Sem acesso ao Lab.' }, { status: 403 });

  const url = new URL(req.url);
  const requested = Number(url.searchParams.get('days'));
  const days = ALLOWED_DAYS.includes(requested) ? requested : 30;
  const all = user.isSystemAdmin && url.searchParams.get('scope') === 'all';
  const since = new Date(Date.now() - (days - 1) * 86_400_000);
  since.setUTCHours(0, 0, 0, 0);

  const messages = await prisma.labAthenaMessage.findMany({
    where: {
      role: 'assistant',
      costUsd: { not: null },
      createdAt: { gte: since },
      ...(all ? {} : { chat: { ownerId: user.userId } }),
    },
    select: {
      createdAt: true,
      modelId: true,
      inputTokens: true,
      outputTokens: true,
      cacheReadTokens: true,
      cacheWriteTokens: true,
      webSearches: true,
      costUsd: true,
      chat: { select: { ownerId: true, modelId: true } },
    },
  });

  const rows: UsageRow[] = messages.map((message: (typeof messages)[number]) => {
    const { chat, ...row } = message;
    return { ...row, ownerId: chat.ownerId, auto: isAutoModel(chat.modelId) };
  });
  const report = buildUsageReport(rows, days);

  const owners: Array<{ id: string; name: string | null; email: string }> = all
    ? await prisma.user.findMany({
        where: { id: { in: report.byOwner.map((row) => row.ownerId) } },
        select: { id: true, name: true, email: true },
      })
    : [];
  const ownerName = new Map(owners.map((owner) => [owner.id, owner.name || owner.email]));

  return NextResponse.json({
    scope: all ? 'all' : 'me',
    canSeeAll: user.isSystemAdmin,
    baselineModelId: USAGE_BASELINE_MODEL,
    ...report,
    byOwner: all ? report.byOwner.map((row) => ({ ...row, name: ownerName.get(row.ownerId) ?? '—' })) : [],
  });
}
