import { NextResponse } from 'next/server';
import {
  ACCOUNT_JAR_MAX,
  clearAccountJar,
  clearRawSessionToken,
  readAccountJar,
  removeJarAccount,
  syncCurrentIntoJar,
  writeAccountJar,
  writeRawSessionToken,
} from '@/lib/auth/account-jar';

/** Lista contas no jar (+ sincroniza a sessão ativa). */
export async function GET() {
  try {
    const { publicAccounts } = await syncCurrentIntoJar();
    return NextResponse.json({
      accounts: publicAccounts,
      max: ACCOUNT_JAR_MAX,
    });
  } catch (e) {
    console.error('[auth/accounts] GET', e);
    return NextResponse.json({ error: 'accounts_unavailable' }, { status: 500 });
  }
}

/**
 * Remover uma conta do jar, ou todas.
 * Body: `{ userId?: string, all?: boolean }`
 * Se remover a conta ativa, promove outra ou faz sign-out local.
 */
export async function DELETE(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      userId?: string;
      all?: boolean;
    };

    if (body.all) {
      await clearAccountJar();
      await clearRawSessionToken();
      return NextResponse.json({ ok: true, signedOut: true });
    }

    const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
    if (!userId) {
      return NextResponse.json({ error: 'userId_required' }, { status: 400 });
    }

    const { jar, activeUserId } = await syncCurrentIntoJar();
    const next = removeJarAccount(jar, userId);
    await writeAccountJar(next);

    if (activeUserId === userId) {
      const fallback = next.accounts[0];
      if (fallback) {
        await writeRawSessionToken(fallback.token);
        return NextResponse.json({ ok: true, switchedTo: fallback.userId });
      }
      await clearRawSessionToken();
      return NextResponse.json({ ok: true, signedOut: true });
    }

    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error('[auth/accounts] DELETE', e);
    return NextResponse.json({ error: 'remove_failed' }, { status: 500 });
  }
}

/** Garante que a sessão actual está no jar (antes de “adicionar conta”). */
export async function POST() {
  try {
    const { publicAccounts, activeUserId } = await syncCurrentIntoJar();
    if (!activeUserId) {
      return NextResponse.json({ error: 'not_authenticated' }, { status: 401 });
    }
    if (publicAccounts.length >= ACCOUNT_JAR_MAX) {
      return NextResponse.json(
        { error: 'jar_full', max: ACCOUNT_JAR_MAX, accounts: publicAccounts },
        { status: 409 },
      );
    }
    // Re-read after sync — jar already written
    const jar = await readAccountJar();
    return NextResponse.json({
      ok: true,
      accounts: jar.accounts.map((a) => ({
        userId: a.userId,
        email: a.email,
        name: a.name,
        image: a.image,
        active: a.userId === activeUserId,
      })),
      max: ACCOUNT_JAR_MAX,
    });
  } catch (e) {
    console.error('[auth/accounts] POST prepare', e);
    return NextResponse.json({ error: 'prepare_failed' }, { status: 500 });
  }
}
