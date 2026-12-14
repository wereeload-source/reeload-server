/**
 * The API process keeps Indian time, so its log lines show IST rather than the server's UTC. Imported first
 * in main.ts. Business dates never rely on this: they use the IST helpers in common/time.ts, which give the
 * same answer in any zone, and the database is always spoken to in UTC (see prisma.service.ts).
 */
process.env.TZ ||= 'Asia/Kolkata';
