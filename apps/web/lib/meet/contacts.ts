import 'server-only';

import { prisma } from '@/lib/prisma';

export type MeetContactSource = 'saved' | 'team' | 'recent';

export type MeetContactSuggestion = {
  id: string | null;
  email: string;
  name: string;
  source: MeetContactSource;
};

type MeetContactDelegate = {
  findMany: (args: {
    where: { ownerId: string; companyId: string };
    orderBy: { name: 'asc' };
    take: number;
  }) => Promise<Array<{ id: string; email: string; name: string | null }>>;
  upsert: (args: {
    where: { ownerId_companyId_email: { ownerId: string; companyId: string; email: string } };
    create: { companyId: string; ownerId: string; email: string; name: string | null };
    update: { name?: string | null };
  }) => Promise<{ id: string; email: string; name: string | null }>;
  deleteMany: (args: {
    where: { id: string; ownerId: string; companyId: string };
  }) => Promise<{ count: number }>;
};

function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

function nameFromEmail(email: string): string {
  const local = email.split('@')[0] || '';
  const words = local
    .replace(/[._-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1));
  return words.join(' ');
}

function contactDelegate(): MeetContactDelegate | null {
  const client = prisma as unknown as { meetContact?: MeetContactDelegate };
  return client.meetContact ?? null;
}

export async function rememberMeetContacts(opts: {
  ownerId?: string | null;
  companyId: string;
  emails: string[];
  names?: Record<string, string>;
}): Promise<void> {
  const ownerId = opts.ownerId?.trim();
  if (!ownerId) return;
  const contacts = contactDelegate();
  if (!contacts) return;

  const unique = Array.from(
    new Set(opts.emails.map(normalizeEmail).filter((email) => email.includes('@'))),
  );
  if (unique.length === 0) return;

  await Promise.all(
    unique.map(async (email) => {
      const given = opts.names?.[email]?.trim();
      try {
        await contacts.upsert({
          where: { ownerId_companyId_email: { ownerId, companyId: opts.companyId, email } },
          create: {
            companyId: opts.companyId,
            ownerId,
            email,
            name: given || null,
          },
          update: given ? { name: given } : {},
        });
      } catch (error) {
        console.warn('[meet/contacts] remember failed', email, error);
      }
    }),
  );
}

export async function upsertMeetContact(opts: {
  ownerId: string;
  companyId: string;
  email: string;
  name?: string | null;
}): Promise<MeetContactSuggestion | null> {
  const contacts = contactDelegate();
  if (!contacts) return null;
  const email = normalizeEmail(opts.email);
  if (!email.includes('@')) return null;
  const name = opts.name?.trim() || null;
  const row = await contacts.upsert({
    where: { ownerId_companyId_email: { ownerId: opts.ownerId, companyId: opts.companyId, email } },
    create: { companyId: opts.companyId, ownerId: opts.ownerId, email, name },
    update: { name },
  });
  return { id: row.id, email: row.email, name: row.name || nameFromEmail(row.email), source: 'saved' };
}

export async function deleteMeetContact(opts: {
  ownerId: string;
  companyId: string;
  id: string;
}): Promise<boolean> {
  const contacts = contactDelegate();
  if (!contacts) return false;
  const result = await contacts.deleteMany({
    where: { id: opts.id, ownerId: opts.ownerId, companyId: opts.companyId },
  });
  return result.count > 0;
}

export async function listMeetContactSuggestions(opts: {
  ownerId: string;
  companyId: string;
  query?: string;
  /** When true, only return contacts saved in MeetContact (for the Contactos manager). */
  savedOnly?: boolean;
}): Promise<MeetContactSuggestion[]> {
  const query = opts.query?.trim().toLowerCase() || '';
  const matches = (email: string, name: string) =>
    !query || email.includes(query) || name.toLowerCase().includes(query);

  const byEmail = new Map<string, MeetContactSuggestion>();
  const put = (row: MeetContactSuggestion) => {
    const email = normalizeEmail(row.email);
    if (!email.includes('@') || !matches(email, row.name)) return;
    const existing = byEmail.get(email);
    if (!existing) {
      byEmail.set(email, { ...row, email });
      return;
    }
    const rank = { saved: 0, team: 1, recent: 2 };
    if (rank[row.source] < rank[existing.source]) {
      byEmail.set(email, { ...row, email, name: row.name || existing.name });
      return;
    }
    if (!existing.name && row.name) {
      byEmail.set(email, { ...existing, name: row.name });
    }
  };

  const contacts = contactDelegate();
  if (contacts) {
    try {
      const saved = await contacts.findMany({
        where: { ownerId: opts.ownerId, companyId: opts.companyId },
        orderBy: { name: 'asc' },
        take: 200,
      });
      for (const row of saved) {
        put({
          id: row.id,
          email: row.email,
          name: row.name?.trim() || nameFromEmail(row.email),
          source: 'saved',
        });
      }
    } catch (error) {
      console.warn('[meet/contacts] saved list failed', error);
    }
  }

  if (!opts.savedOnly) {
    try {
      const team = await prisma.companyUser.findMany({
        where: { companyId: opts.companyId, user: { isActive: true } },
        select: { user: { select: { id: true, name: true, email: true } } },
        take: 200,
      });
      for (const row of team) {
        const email = row.user.email?.trim();
        if (!email) continue;
        put({
          id: null,
          email,
          name: row.user.name?.trim() || nameFromEmail(email),
          source: 'team',
        });
      }
    } catch (error) {
      console.warn('[meet/contacts] team list failed', error);
    }

    try {
      const recent = await prisma.meetParticipant.findMany({
        where: {
          email: { not: null },
          session: { companyId: opts.companyId, createdById: opts.ownerId },
        },
        select: { email: true, displayName: true, user: { select: { name: true, email: true } } },
        orderBy: { invitedAt: 'desc' },
        take: 300,
      });
      for (const row of recent) {
        const email = (row.email || row.user?.email || '').trim();
        if (!email) continue;
        put({
          id: null,
          email,
          name: row.displayName?.trim() || row.user?.name?.trim() || nameFromEmail(email),
          source: 'recent',
        });
      }
    } catch (error) {
      console.warn('[meet/contacts] recent list failed', error);
    }
  }

  return Array.from(byEmail.values()).sort((a, b) => {
    const rank = { saved: 0, team: 1, recent: 2 };
    const bySource = rank[a.source] - rank[b.source];
    if (bySource !== 0) return bySource;
    return (a.name || a.email).localeCompare(b.name || b.email, undefined, { sensitivity: 'base' });
  });
}
