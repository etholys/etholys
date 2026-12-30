export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { requireLabAccessForSession } from '@/lib/lab/access';
import { parseBudgetUsd } from '@/lib/lab-athena/budget';
import {
  listBudgetPeople,
  loadUserBudget,
  saveDefaultMonthlyUsd,
  saveUserBudget,
} from '@/lib/lab-athena/budget-store';
import { prisma } from '@/lib/prisma';

export async function GET() {
  const user = await requireLabAccessForSession();
  if (!user) return NextResponse.json({ error: 'Sem acesso ao Lab.' }, { status: 403 });

  const mine = await loadUserBudget(user.userId);
  if (!user.isSystemAdmin) return NextResponse.json({ mine });

  const admin = await listBudgetPeople();
  return NextResponse.json({ mine, canEdit: true, ...admin });
}

export async function PATCH(req: Request) {
  const user = await requireLabAccessForSession();
  if (!user) return NextResponse.json({ error: 'Sem acesso ao Lab.' }, { status: 403 });
  if (!user.isSystemAdmin) return NextResponse.json({ error: 'Só o system admin altera limites.' }, { status: 403 });

  let body: {
    defaultMonthlyUsd?: unknown;
    userId?: unknown;
    monthlyUsd?: unknown;
    unlimited?: unknown;
    inherit?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Pedido inválido.' }, { status: 400 });
  }

  if ('defaultMonthlyUsd' in body) {
    const parsed = parseBudgetUsd(body.defaultMonthlyUsd);
    if (parsed === undefined) return NextResponse.json({ error: 'Limite inválido.' }, { status: 400 });
    await saveDefaultMonthlyUsd(parsed);
  }

  if (typeof body.userId === 'string' && body.userId) {
    const target = await prisma.user.findUnique({ where: { id: body.userId }, select: { id: true } });
    if (!target) return NextResponse.json({ error: 'Pessoa não encontrada.' }, { status: 404 });
    if (body.inherit === true) {
      await saveUserBudget(target.id, { inherit: true });
    } else if (body.unlimited === true) {
      await saveUserBudget(target.id, { unlimited: true });
    } else {
      const parsed = parseBudgetUsd(body.monthlyUsd);
      if (parsed === undefined || parsed === null) {
        return NextResponse.json({ error: 'Limite inválido.' }, { status: 400 });
      }
      await saveUserBudget(target.id, { monthlyUsd: parsed });
    }
  }

  const mine = await loadUserBudget(user.userId);
  const admin = await listBudgetPeople();
  return NextResponse.json({ mine, canEdit: true, ...admin });
}
