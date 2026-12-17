import { NextResponse } from 'next/server';
import {
  decodeSessionToken,
  syncCurrentIntoJar,
  upsertJarAccount,
  writeAccountJar,
  writeRawSessionToken,
} from '@/lib/auth/account-jar';

/** Alterna a sessão activa para outra conta já no jar. */
export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as { userId?: string };
    const targetId = typeof body.userId === 'string' ? body.userId.trim() : '';
    if (!targetId) {
      return NextResponse.json({ error: 'userId_required' }, { status: 400 });
    }

    const { jar, activeUserId } = await syncCurrentIntoJar();
    if (activeUserId === targetId) {
      return NextResponse.json({ ok: true, alreadyActive: true });
    }

    const target = jar.accounts.find((a) => a.userId === targetId);
    if (!target) {
      return NextResponse.json({ error: 'account_not_in_jar' }, { status: 404 });
    }

    const payload = await decodeSessionToken(target.token);
    const decodedId =
      (typeof payload?.id === 'string' && payload.id) ||
      (typeof payload?.sub === 'string' && payload.sub) ||
      null;
    if (!decodedId || decodedId !== targetId) {
      // Token inválido — remove e falha
      const cleaned = { v: 1 as const, accounts: jar.accounts.filter((a) => a.userId !== targetId) };
      await writeAccountJar(cleaned);
      return NextResponse.json({ error: 'account_session_expired' }, { status: 410 });
    }

    // Promove target; current already upserted by sync
    const next = upsertJarAccount(jar, { ...target, addedAt: target.addedAt || Date.now() });
    await writeAccountJar(next);
    await writeRawSessionToken(target.token);

    return NextResponse.json({
      ok: true,
      userId: targetId,
      email: target.email,
    });
  } catch (e) {
    console.error('[auth/accounts/switch]', e);
    return NextResponse.json({ error: 'switch_failed' }, { status: 500 });
  }
}
