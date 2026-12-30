export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { hasGeminiApiKey } from '@/lib/gemini-client';
import { hasLlmApiKey } from '@/lib/llm-client';
import { requireLabAccessForSession } from '@/lib/lab/access';
import { loadUserBudget } from '@/lib/lab-athena/budget-store';
import { ASSISTANT_MODELS } from '@/lib/lab-athena/models';
import { prisma } from '@/lib/prisma';

export async function GET() {
  const user = await requireLabAccessForSession();
  if (!user) return NextResponse.json({ error: 'Sem acesso ao Lab.' }, { status: 403 });

  const [chats, projects, budget] = await Promise.all([
    prisma.labAthenaChat.findMany({
      where: { ownerId: user.userId },
      orderBy: { updatedAt: 'desc' },
      take: 100,
      select: {
        id: true,
        title: true,
        modelId: true,
        effort: true,
        webSearch: true,
        projectId: true,
        updatedAt: true,
      },
    }),
    prisma.labAthenaProject.findMany({
      where: { ownerId: user.userId },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, name: true, instructions: true, updatedAt: true },
    }),
    loadUserBudget(user.userId),
  ]);

  return NextResponse.json({
    providers: { anthropic: hasLlmApiKey(), gemini: hasGeminiApiKey() },
    models: ASSISTANT_MODELS,
    chats,
    projects,
    budget,
  });
}
