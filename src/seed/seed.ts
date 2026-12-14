/**
 * Creates the five demo accounts so every role can be tried, and with `--sample-jobs` a sample client and three jobs.
 * `pnpm db:seed` does both; the hosted API runs it at start without the flag, so it only ever adds missing accounts.
 * Safe to repeat: it skips what already exists. Never run it on production data.
 */
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { DEFAULT_PASSWORD } from '../auth/default-password.js';
import { Passwords } from '../auth/passwords.js';
import { AppModule } from '../app.module.js';
import { PrismaService } from '../prisma/prisma.service.js';

const DEMO_PASSWORD = process.env.SEED_PASSWORD ?? 'Reeload#2025';
/** Set SEED_RESET_PASSWORDS=true to also give the existing demo accounts DEMO_PASSWORD (otherwise they are left alone). */
const RESET = process.env.SEED_RESET_PASSWORDS === 'true';
const SAMPLE_JOBS = process.argv.includes('--sample-jobs');

const USERS = [
  { email: 'admin@reeload.test', fullName: 'Aarav Admin', role: 'admin' },
  { email: 'sales@reeload.test', fullName: 'Sana Sales', role: 'sales' },
  { email: 'ops@reeload.test', fullName: 'Om Operations', role: 'ops' },
  {
    email: 'accounts@reeload.test',
    fullName: 'Anita Accounts',
    role: 'accounts',
  },
  {
    email: 'reelmaker@reeload.test',
    fullName: 'Ravi Reelmaker',
    role: 'reelmaker',
    phone: '+919876500001',
  },
] as const;

const app = await NestFactory.createApplicationContext(AppModule, {
  logger: ['error', 'warn'],
});
try {
  const prisma = app.get(PrismaService);
  const hasher = app.get(Passwords);
  const passwordHash = await hasher.hash(DEMO_PASSWORD);
  // Seeded with the starting password, an account must choose its own like any new one.
  const mustChangePassword = DEMO_PASSWORD === DEFAULT_PASSWORD;

  for (const u of USERS) {
    const user = await prisma.user.upsert({
      where: { email: u.email },
      update: RESET ? { passwordHash, mustChangePassword } : {},
      create: { ...u, passwordHash, mustChangePassword },
    });
    if (u.role === 'reelmaker') {
      await prisma.reelmaker.upsert({
        where: { userId: user.id },
        update: {},
        create: { userId: user.id, kind: 'full_time', baseCity: 'Hyderabad' },
      });
    }
  }

  if (SAMPLE_JOBS && !(await prisma.job.count())) {
    const client =
      (await prisma.client.findFirst({ where: { phone: '+919000000001' } })) ??
      (await prisma.client.create({
        data: { name: 'Sample Client', phone: '+919000000001' },
      }));
    const sales = await prisma.user.findUniqueOrThrow({
      where: { email: 'sales@reeload.test' },
    });
    const day = (n: number) => new Date(Date.now() + n * 86_400_000);
    for (const [i, city] of ['Hyderabad', 'Bengaluru', 'Chennai'].entries()) {
      await prisma.job.create({
        data: {
          clientId: client.id,
          city,
          status: 'confirmed',
          startsAt: day(2 + i),
          durationMinutes: 240,
          createdById: sales.id,
          money: { create: { agreedAmount: 12000 + i * 3000 } },
        },
      });
    }
  }
  // The password is never printed: logs on a hosted server are readable by more people than the owner.
  const usingDefault = process.env.SEED_PASSWORD === undefined;
  console.log(
    `Seeded ${USERS.length} accounts${SAMPLE_JOBS ? ' and sample jobs' : ''}${RESET ? ' and reset their passwords' : ''}. ${usingDefault ? 'Password: the public default (set SEED_PASSWORD).' : 'Password: SEED_PASSWORD.'}`,
  );
} finally {
  await app.close();
}
