// Seeds the disposable staging DB used by ANVIL live previews: one admin login + demo company.
// Runs with NODE_PATH=<workspace>/apps/web/node_modules so it uses the workspace Prisma client.
/* eslint-disable @typescript-eslint/no-require-imports */
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');

async function main() {
  const prisma = new PrismaClient();
  const email = process.env.PREVIEW_EMAIL;
  const password = process.env.PREVIEW_PASSWORD;
  if (!email || !password) throw new Error('PREVIEW_EMAIL / PREVIEW_PASSWORD missing');
  try {
    const hash = await bcrypt.hash(password, 10);
    const user = await prisma.user.upsert({
      where: { email },
      update: { password: hash, isActive: true, role: 'ADMIN' },
      create: { email, name: 'ANVIL Preview', password: hash, role: 'ADMIN', locale: 'pt' },
    });
    let company = await prisma.company.findFirst({ where: { name: 'ANVIL Preview Co' } });
    if (!company) {
      company = await prisma.company.create({ data: { name: 'ANVIL Preview Co', shortName: 'ANVIL' } });
    }
    await prisma.companyUser.upsert({
      where: { userId_companyId: { userId: user.id, companyId: company.id } },
      update: { role: 'ADMIN', isDefault: true },
      create: { userId: user.id, companyId: company.id, role: 'ADMIN', isDefault: true },
    });
    console.log(`seed ok: ${email} · company ${company.id}`);
    console.log(`ANVIL_PREVIEW_USER_ID=${user.id}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(`seed error: ${e && e.message ? e.message : e}`);
  process.exit(1);
});
