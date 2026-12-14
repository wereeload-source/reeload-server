import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../common/audit.service.js';
import { findClientByPhone, phoneDigits } from '../common/client-phone.js';
import type { AuthUser } from '../common/types.js';
import type { Prisma } from '../generated/prisma/client.js';
import { MoneyService } from '../money/money.service.js';
import { TX_OPTIONS, type Db } from '../prisma/db.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { totalDue } from './client-totals.js';
import type {
  CreateClientInput,
  ListClientsInput,
  UpdateClientInput,
} from './clients.schemas.js';

const clean = (s: string | null | undefined): string | null =>
  s && s.trim() ? s.trim() : null;

@Injectable()
export class ClientsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly money: MoneyService,
    private readonly audit: AuditService,
  ) {}

  async list(q: ListClientsInput) {
    const digits = phoneDigits(q.q);
    const where: Prisma.ClientWhereInput = {
      ...(q.city ? { city: { equals: q.city, mode: 'insensitive' } } : {}),
      ...(q.q
        ? {
            OR: [
              { name: { contains: q.q, mode: 'insensitive' } },
              { contactName: { contains: q.q, mode: 'insensitive' } },
              ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : []),
            ],
          }
        : {}),
    };
    const [clients, total, cities] = await Promise.all([
      this.prisma.client.findMany({
        where,
        include: {
          jobs: {
            where: { status: { not: 'cancelled' } },
            select: { id: true, startsAt: true },
          },
        },
        orderBy: { name: 'asc' },
        take: q.limit,
      }),
      this.prisma.client.count({ where }),
      this.prisma.client.findMany({
        where: { city: { not: null } },
        distinct: ['city'],
        select: { city: true },
        orderBy: { city: 'asc' },
      }),
    ]);
    const sums = await this.money.summaries(
      this.prisma,
      clients.flatMap((c) => c.jobs.map((j) => j.id)),
    );
    const items = clients
      .map(({ jobs, ...c }) => {
        const shoots = jobs.flatMap((j) => (j.startsAt ? [j.startsAt] : []));
        return {
          ...c,
          jobs: jobs.length,
          lastShootAt: shoots.length
            ? new Date(Math.max(...shoots.map((d) => d.getTime())))
            : null,
          balanceDue: totalDue(jobs.map((j) => sums.get(j.id)?.balance)),
        };
      })
      .sort(
        (a, b) =>
          (b.lastShootAt?.getTime() ?? 0) - (a.lastShootAt?.getTime() ?? 0),
      );
    return { items, total, cities: cities.map((c) => c.city!) };
  }

  /** One client with their jobs and every logged call, whoever on Sales made it. */
  async get(id: string) {
    const client = await this.prisma.client.findUnique({ where: { id } });
    if (!client) throw new NotFoundException('Client not found');
    const [jobs, contacts] = await Promise.all([
      this.money.accountRows(this.prisma, { clientId: id }),
      this.prisma.contactLog.findMany({
        where: { OR: [{ clientId: id }, { phone: client.phone }] },
        include: { salesperson: { select: { fullName: true } } },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    ]);
    const live = jobs.filter((j) => j.status !== 'cancelled');
    return {
      ...client,
      totalJobs: live.length,
      totalAgreed: totalDue(live.map((j) => j.agreedAmount)),
      balanceDue: totalDue(live.map((j) => j.balance)),
      jobs,
      contacts: contacts.map(({ salesperson, ...c }) => ({
        ...c,
        salespersonName: salesperson.fullName,
      })),
    };
  }

  async create(user: AuthUser, body: CreateClientInput) {
    const phone = phoneDigits(body.phone);
    return this.prisma.$transaction(async (tx) => {
      await this.assertFree(tx, phone);
      const client = await tx.client.create({
        data: {
          name: body.name.trim(),
          contactName: clean(body.contact_name),
          phone,
          whatsapp: phoneDigits(body.whatsapp) || phone,
          city: clean(body.city),
          address: clean(body.address),
          mapsUrl: clean(body.maps_url),
          createdById: user.id,
        },
      });
      await this.audit.record(tx, user.id, 'insert', 'clients', client.id, {
        name: client.name,
      });
      return client;
    }, TX_OPTIONS);
  }

  async update(user: AuthUser, id: string, body: UpdateClientInput) {
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.client.findUnique({ where: { id } });
      if (!current) throw new NotFoundException('Client not found');
      const phone = body.phone ? phoneDigits(body.phone) : undefined;
      if (phone && phone !== current.phone)
        await this.assertFree(tx, phone, id);
      const data: Prisma.ClientUpdateInput = {
        ...(body.name !== undefined ? { name: body.name.trim() } : {}),
        ...(phone ? { phone } : {}),
        ...(body.whatsapp !== undefined
          ? { whatsapp: phoneDigits(body.whatsapp) || null }
          : {}),
        ...(body.contact_name !== undefined
          ? { contactName: clean(body.contact_name) }
          : {}),
        ...(body.city !== undefined ? { city: clean(body.city) } : {}),
        ...(body.address !== undefined ? { address: clean(body.address) } : {}),
        ...(body.maps_url !== undefined
          ? { mapsUrl: clean(body.maps_url) }
          : {}),
      };
      const client = await tx.client.update({ where: { id }, data });
      await this.audit.record(tx, user.id, 'update', 'clients', id, {
        fields: Object.keys(data),
      });
      return client;
    }, TX_OPTIONS);
  }

  private async assertFree(db: Db, phone: string, own?: string) {
    const taken = await findClientByPhone(db, phone);
    if (taken && taken.id !== own)
      throw new ConflictException(`${taken.name} already uses this number`);
  }
}
