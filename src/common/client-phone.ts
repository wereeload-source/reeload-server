import type { Db } from '../prisma/db.js';

export const phoneDigits = (s: string | null | undefined): string =>
  (s ?? '').replace(/\D/g, '');

/**
 * Repeat clients are matched by phone number. A number saved with or without the country code is the same
 * client, so an exact match comes first and the last ten digits second.
 */
export async function findClientByPhone(db: Db, raw: string) {
  const digits = phoneDigits(raw);
  if (!digits) return null;
  const exact = await db.client.findUnique({ where: { phone: digits } });
  if (exact || digits.length < 10) return exact;
  return db.client.findFirst({
    where: { phone: { endsWith: digits.slice(-10) } },
    orderBy: { createdAt: 'asc' },
  });
}
