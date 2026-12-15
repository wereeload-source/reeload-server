import {
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import type { Env } from '../config/env.js';

/**
 * Every connection talks to Postgres in UTC. Prisma's Postgres adapter sends times without a zone and reads
 * them back as UTC, so a database whose own zone is IST (a local Postgres picks up the computer's zone) would
 * store every time 5½ hours early. People still see Indian time: the screens and the API's IST helpers convert.
 */
const SESSION_UTC = '-c TimeZone=UTC';

/**
 * Connection settings for node-postgres. With DATABASE_CA_CERT set (Supabase: Project Settings > Database >
 * SSL certificate), the server certificate is verified against it. The sslmode in the URL is dropped then,
 * because node-postgres lets URL parameters override the ssl option. For the same reason an `options` in
 * the URL is moved into the options sent at connection, beside the UTC session setting.
 */
export function pgOptions(
  url: string,
  caCert?: string,
): {
  connectionString: string;
  options: string;
  ssl?: { ca: string; rejectUnauthorized: true };
} {
  const u = new URL(url);
  const options = [u.searchParams.get('options'), SESSION_UTC]
    .filter(Boolean)
    .join(' ');
  u.searchParams.delete('options');
  if (!caCert) return { connectionString: u.toString(), options };
  for (const p of ['sslmode', 'sslrootcert', 'uselibpqcompat'])
    u.searchParams.delete(p);
  return {
    connectionString: u.toString(),
    options,
    ssl: { ca: caCert.replace(/\\n/g, '\n'), rejectUnauthorized: true },
  };
}

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor(config: ConfigService<Env, true>) {
    super({
      adapter: new PrismaPg({
        ...pgOptions(
          config.getOrThrow('DATABASE_URL'),
          config.get('DATABASE_CA_CERT', { infer: true }),
        ),
        max: config.getOrThrow('DB_POOL_MAX'),
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 10_000,
      }),
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
