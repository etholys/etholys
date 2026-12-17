export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { getUserCompanyIds } from '@/lib/tenant';
import {
  deleteMeetContact,
  listMeetContactSuggestions,
  upsertMeetContact,
} from '@/lib/meet/contacts';

export async function GET(req: Request) {
  try {
    const tenant = await getUserCompanyIds();
    if (!tenant) return NextResponse.json({ error: 'No autorizado' }, { status: 401 });

    const { searchParams } = new URL(req.url);
    const companyId = searchParams.get('companyId')?.trim();
    if (!companyId || !tenant.companyIds.includes(companyId)) {
      return NextResponse.json({ error: 'companyId inválido' }, { status: 400 });
    }

    const savedOnly =
      searchParams.get('savedOnly') === '1' || searchParams.get('savedOnly') === 'true';
    const contacts = await listMeetContactSuggestions({
      ownerId: tenant.userId,
      companyId,
      query: searchParams.get('q') || undefined,
      savedOnly,
    });
    return NextResponse.json({ contacts });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Error interno';
    console.error('[meet/contacts] GET', error);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const tenant = await getUserCompanyIds();
    if (!tenant) return NextResponse.json({ error: 'No autorizado' }, { status: 401 });

    const body = (await req.json()) as {
      companyId?: string;
      email?: string;
      name?: string;
    };
    const companyId = body.companyId?.trim();
    if (!companyId || !tenant.companyIds.includes(companyId)) {
      return NextResponse.json({ error: 'companyId inválido' }, { status: 400 });
    }
    const contact = await upsertMeetContact({
      ownerId: tenant.userId,
      companyId,
      email: body.email || '',
      name: body.name,
    });
    if (!contact) {
      return NextResponse.json({ error: 'email inválido' }, { status: 400 });
    }
    return NextResponse.json({ contact });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Error interno';
    console.error('[meet/contacts] POST', error);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const tenant = await getUserCompanyIds();
    if (!tenant) return NextResponse.json({ error: 'No autorizado' }, { status: 401 });

    const { searchParams } = new URL(req.url);
    const companyId = searchParams.get('companyId')?.trim();
    const id = searchParams.get('id')?.trim();
    if (!companyId || !tenant.companyIds.includes(companyId)) {
      return NextResponse.json({ error: 'companyId inválido' }, { status: 400 });
    }
    if (!id) return NextResponse.json({ error: 'id requerido' }, { status: 400 });

    const ok = await deleteMeetContact({
      ownerId: tenant.userId,
      companyId,
      id,
    });
    return NextResponse.json({ ok });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Error interno';
    console.error('[meet/contacts] DELETE', error);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
