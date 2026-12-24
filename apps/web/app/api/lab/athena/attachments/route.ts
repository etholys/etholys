export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { requireLabAccessForSession } from '@/lib/lab/access';
import { ingestAthenaAttachment, sweepOrphanAttachments } from '@/lib/lab-athena/attachments-store';
import { AthenaTurnError } from '@/lib/lab-athena/run-turn';

/** Carrega um ficheiro do composer. Fica solto até a mensagem ser enviada. */
export async function POST(req: Request) {
  const user = await requireLabAccessForSession();
  if (!user) return NextResponse.json({ error: 'Sem acesso ao Lab.' }, { status: 403 });

  let file: File | null = null;
  try {
    const form = await req.formData();
    const value = form.get('file');
    file = value instanceof File ? value : null;
  } catch {
    /* corpo inválido */
  }
  if (!file) return NextResponse.json({ error: 'Nenhum ficheiro recebido.' }, { status: 400 });

  try {
    const attachment = await ingestAthenaAttachment(user.userId, file);
    void sweepOrphanAttachments(user.userId).catch(() => undefined);
    return NextResponse.json({ attachment });
  } catch (error) {
    if (error instanceof AthenaTurnError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error('[athena] attachment upload failed', error);
    return NextResponse.json({ error: 'Não foi possível guardar o anexo.' }, { status: 500 });
  }
}
