import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import {
  BookingService,
  LIVE,
  syncJobStatus,
  windowOf,
} from '../assign/booking.service.js';
import { AuditService } from '../common/audit.service.js';
import {
  findClientByPhone,
  phoneDigits as digits,
} from '../common/client-phone.js';
import { jobCode, parseJobCode } from '../common/job-code.js';
import { NoticesService } from '../common/notices.service.js';
import { canSeeMoney, isStaff, type AuthUser } from '../common/types.js';
import { WorkflowService } from '../common/workflow.service.js';
import {
  istDayMonth,
  istDayRange,
  istStamp as stamp,
  istToday,
} from '../common/time.js';
import { MoneyService } from '../money/money.service.js';
import { TX_OPTIONS, type Db } from '../prisma/db.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { activityKind, describeActivity } from './job-activity.js';
import {
  AWAITING_FILES,
  dueTimes,
  filesState,
  type DueRules,
  type FilesState,
} from './job-files.js';
import type {
  CreateJobInput,
  JobView,
  ListJobsInput,
  RescheduleInput,
  UpdateJobInput,
} from './jobs.schemas.js';

const clean = (s: string | null | undefined): string | null =>
  s && s.trim() ? s.trim() : null;

const JOB_INCLUDE = (money: boolean) =>
  ({
    client: { select: { name: true, phone: true } },
    ...(money ? { money: { select: { agreedAmount: true } } } : {}),
    assignments: {
      where: {
        status: { in: ['pending', 'accepted'] as ('pending' | 'accepted')[] },
      },
      select: {
        id: true,
        reelmakerId: true,
        status: true,
        createdAt: true,
        respondedAt: true,
        reelmaker: {
          select: { fullName: true, reelmaker: { select: { kind: true } } },
        },
      },
    },
    checkins: { where: { verifiedAt: null }, select: { id: true } },
    uploads: {
      where: {
        status: 'complete' as const,
        kind: { in: ['raw', 'edited'] as ('raw' | 'edited')[] },
      },
      select: { kind: true },
    },
    shareLinks: { where: { revokedAt: null }, select: { id: true } },
  }) satisfies Prisma.JobInclude;

@Injectable()
export class JobsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notices: NoticesService,
    private readonly workflow: WorkflowService,
    private readonly booking: BookingService,
    private readonly money: MoneyService,
    private readonly settings: SettingsService,
  ) {}

  private async dueRules(): Promise<DueRules> {
    const [rawHours, editedDays] = await Promise.all([
      this.settings.number('raw_due_hours'),
      this.settings.number('edited_due_days'),
    ]);
    return { rawHours, editedDays };
  }

  /** What a job looks like on the wire. Prices only for Admin, Sales and Accounts. */
  private present(
    job: {
      number: number;
      client: { name: string; phone: string };
      money?: { agreedAmount: Prisma.Decimal } | null;
      assignments: {
        id: string;
        reelmakerId: string;
        status: string;
        createdAt: Date;
        respondedAt: Date | null;
        reelmaker: {
          fullName: string;
          reelmaker: { kind: string } | null;
        };
      }[];
      status: string;
      startsAt: Date | null;
      durationMinutes: number | null;
      checkins: { id: string }[];
      uploads: { kind: string }[];
      shareLinks: { id: string }[];
    } & Record<string, unknown>,
    user: AuthUser,
    rules: DueRules,
  ) {
    const {
      client,
      money,
      assignments,
      checkins,
      uploads,
      shareLinks,
      ...rest
    } = job;
    const files: FilesState | null = filesState(
      {
        status: job.status,
        startsAt: job.startsAt,
        durationMinutes: job.durationMinutes,
        uploadKinds: uploads.map((u) => u.kind),
        checkinWaiting: checkins.length > 0,
        liveLink: shareLinks.length > 0,
      },
      rules,
      Date.now(),
    );
    return {
      ...rest,
      code: jobCode(job.number),
      clientName: client.name,
      clientPhone: client.phone,
      ...(canSeeMoney(user.role)
        ? { agreedAmount: money?.agreedAmount ?? null }
        : {}),
      assignments: assignments.map((a) => ({
        id: a.id,
        reelmakerId: a.reelmakerId,
        status: a.status,
        fullName: a.reelmaker.fullName,
        kind: a.reelmaker.reelmaker?.kind ?? null,
        assignedAt: a.createdAt,
        respondedAt: a.respondedAt,
      })),
      // Reelmakers only ever see their own shoot, not the office's to-do state.
      filesState: user.role === 'reelmaker' ? null : files,
    };
  }

  /** Jobs past a raw or edited deadline with nothing uploaded for it. */
  private async overdueIds(rules: DueRules): Promise<string[]> {
    const now = Date.now();
    const jobs = await this.prisma.job.findMany({
      where: {
        status: { in: [...AWAITING_FILES] },
        startsAt: { lt: new Date(now) },
      },
      select: {
        id: true,
        status: true,
        startsAt: true,
        durationMinutes: true,
        uploads: {
          where: { status: 'complete', kind: { in: ['raw', 'edited'] } },
          select: { kind: true },
        },
      },
    });
    return jobs
      .filter((j) =>
        filesState(
          {
            ...j,
            uploadKinds: j.uploads.map((u) => u.kind),
            checkinWaiting: false,
            liveLink: true,
          },
          rules,
          now,
        )?.kind.endsWith('_late'),
      )
      .map((j) => j.id);
  }

  private async viewWhere(
    view: JobView,
    rules: DueRules,
  ): Promise<Prisma.JobWhereInput> {
    switch (view) {
      case 'checkin_approval':
        return { checkins: { some: { verifiedAt: null } } };
      case 'ready_for_review':
        return { status: 'uploaded' };
      case 'overdue_uploads':
        return { id: { in: await this.overdueIds(rules) } };
      case 'link_not_sent':
        return { status: 'paid', shareLinks: { none: { revokedAt: null } } };
      case 'pending_approval':
        return { priceChanges: { some: { status: 'pending' } } };
      case 'extra_time':
        return { extraTime: { some: { decision: 'pending' } } };
      default:
        return {};
    }
  }

  /** The numbers on the job list's tabs and the menu badges, and the cities for the filter. */
  async counts(user: AuthUser) {
    const rules = await this.dueRules();
    const views = [
      'all',
      'checkin_approval',
      'ready_for_review',
      'overdue_uploads',
      'link_not_sent',
      'pending_approval',
      'extra_time',
    ] as const;
    const [counted, unassigned, cities, draft, confirmed, callsToday] =
      await Promise.all([
        Promise.all(
          views.map(async (v) =>
            this.prisma.job.count({ where: await this.viewWhere(v, rules) }),
          ),
        ),
        this.prisma.job.count({
          where: {
            status: 'confirmed',
            assignments: { none: { status: { in: [...LIVE] } } },
          },
        }),
        this.prisma.job.findMany({
          distinct: ['city'],
          select: { city: true },
          orderBy: { city: 'asc' },
        }),
        this.prisma.job.count({
          where: { status: { in: ['lead', 'draft'] } },
        }),
        this.prisma.job.count({ where: { status: 'confirmed' } }),
        this.callsToday(user),
      ]);
    const [
      all,
      checkinApproval,
      readyForReview,
      overdueUploads,
      linkNotSent,
      pendingApproval,
      extraTime,
    ] = counted as [number, number, number, number, number, number, number];
    return {
      all,
      draft,
      confirmed,
      extraTime,
      callsToday,
      ...(canSeeMoney(user.role) ? { pendingApproval } : {}),
      checkinApproval,
      readyForReview,
      overdueUploads,
      linkNotSent,
      unassigned,
      cities: cities.map((c) => c.city),
    };
  }

  /** The caller's own calls logged today, for the Contact log badge. Operations has none. */
  private async callsToday(user: AuthUser): Promise<number> {
    if (user.role !== 'sales' && user.role !== 'admin') return 0;
    const { from, to } = istDayRange(istToday());
    return this.prisma.contactLog.count({
      where: {
        createdAt: { gte: new Date(from), lt: new Date(to) },
        ...(user.role === 'admin' ? {} : { salespersonId: user.id }),
      },
    });
  }

  /** A job's history in plain words, newest first, and when it first reached each status. */
  async activity(user: AuthUser, id: string) {
    const job = await this.prisma.job.findUnique({
      where: { id },
      select: {
        createdAt: true,
        assignments: {
          select: { id: true, reelmaker: { select: { fullName: true } } },
        },
      },
    });
    if (!job) throw new NotFoundException('Job not found');
    const names = new Map(
      job.assignments.map((a) => [a.id, a.reelmaker.fullName]),
    );
    // Payment and price rows are read only for the roles that may see money.
    const money = canSeeMoney(user.role) ? ['payments', 'price_changes'] : [];
    const rows = await this.prisma.auditLog.findMany({
      where: {
        OR: [
          { entity: 'jobs', entityId: id },
          { entity: 'assignments', entityId: { in: [...names.keys()] } },
          {
            entity: { in: ['extra_time', 'share_links', ...money] },
            details: { path: ['jobId'], equals: id },
          },
        ],
      },
      include: { actor: { select: { fullName: true } } },
      orderBy: { id: 'desc' },
      take: 100,
    });
    const reached: Record<string, Date> = { lead: job.createdAt };
    for (const r of [...rows].reverse()) {
      const to = (r.details as { to?: string }).to;
      if (r.action === 'status' && to && !reached[to]) reached[to] = r.at;
    }
    const items = rows.flatMap((r) => {
      const title = describeActivity({
        action: r.action,
        entity: r.entity,
        details: r.details as Record<string, unknown>,
        reelmaker: names.get(r.entityId ?? '') ?? null,
      });
      return title
        ? [
            {
              id: r.id,
              title,
              at: r.at,
              by: r.actor?.fullName ?? null,
              kind: activityKind(
                r.action,
                r.entity,
                r.details as Record<string, unknown>,
              ),
            },
          ]
        : [];
    });
    return { items, reached };
  }

  async list(user: AuthUser, q: ListJobsInput) {
    if (q.view === 'pending_approval' && !canSeeMoney(user.role))
      throw new BadRequestException('Unknown view');
    const code = q.q ? parseJobCode(q.q) : null;
    const rules = await this.dueRules();
    const where: Prisma.JobWhereInput = {
      AND: [await this.viewWhere(q.view, rules)],
      ...(q.reelmaker_id
        ? {
            assignments: {
              some: {
                reelmakerId: q.reelmaker_id,
                status: { in: [...LIVE] },
              },
            },
          }
        : {}),
      ...(q.status ? { status: { in: q.status as never[] } } : {}),
      ...(q.city ? { city: { contains: q.city, mode: 'insensitive' } } : {}),
      ...(q.from || q.to
        ? {
            startsAt: {
              ...(q.from ? { gte: new Date(q.from) } : {}),
              ...(q.to ? { lt: new Date(q.to) } : {}),
            },
          }
        : {}),
      ...(q.q
        ? {
            OR: [
              { city: { contains: q.q, mode: 'insensitive' } },
              { area: { contains: q.q, mode: 'insensitive' } },
              { address: { contains: q.q, mode: 'insensitive' } },
              { client: { name: { contains: q.q, mode: 'insensitive' } } },
              {
                assignments: {
                  some: {
                    status: { in: [...LIVE] },
                    reelmaker: {
                      fullName: { contains: q.q, mode: 'insensitive' },
                    },
                  },
                },
              },
              ...(digits(q.q).length >= 4
                ? [{ client: { phone: { contains: digits(q.q) } } }]
                : []),
              ...(code !== null ? [{ number: code }] : []),
            ],
          }
        : {}),
    };
    const [jobs, total] = await this.prisma.$transaction([
      this.prisma.job.findMany({
        where,
        include: JOB_INCLUDE(canSeeMoney(user.role)),
        orderBy:
          q.sort === 'created_desc'
            ? [{ createdAt: 'desc' }]
            : [
                {
                  startsAt: {
                    sort: q.sort === 'shoot_asc' ? 'asc' : 'desc',
                    nulls: 'last',
                  },
                },
                { createdAt: 'desc' },
              ],
        take: q.limit,
        skip: q.offset,
      }),
      this.prisma.job.count({ where }),
    ]);
    const sums = canSeeMoney(user.role)
      ? await this.money.summaries(
          this.prisma,
          jobs.map((j) => j.id),
        )
      : null;
    return {
      items: jobs.map((j) => ({
        ...this.present(j, user, rules),
        ...(sums ? { balance: sums.get(j.id)?.balance ?? null } : {}),
      })),
      total,
    };
  }

  /** Extra minutes on a job. No amounts: whether to charge for them is Sales' business. */
  private async extraTime(jobId: string) {
    const rows = await this.prisma.extraTime.findMany({
      where: { jobId },
      select: {
        id: true,
        minutes: true,
        note: true,
        decision: true,
        createdAt: true,
        addedBy: { select: { fullName: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(({ decision, addedBy, ...row }) => ({
      ...row,
      addedByName: addedBy?.fullName ?? null,
      withSales: decision === 'pending',
    }));
  }

  async get(user: AuthUser, id: string) {
    if (user.role === 'reelmaker') {
      const mine = await this.prisma.assignment.findFirst({
        where: {
          jobId: id,
          reelmakerId: user.id,
          status: { in: ['pending', 'accepted'] },
        },
      });
      if (!mine) throw new NotFoundException('Job not found');
    }
    const job = await this.prisma.job.findUnique({
      where: { id },
      include: JOB_INCLUDE(canSeeMoney(user.role)),
    });
    if (!job) throw new NotFoundException('Job not found');
    const rules = await this.dueRules();
    const shown = {
      ...this.present(job, user, rules),
      extraTime: user.role === 'reelmaker' ? [] : await this.extraTime(id),
      lastRelease:
        isStaff(user.role) && job.status === 'confirmed'
          ? await this.lastRelease(id)
          : null,
    };
    if (!job.startsAt || !job.durationMinutes || user.role === 'reelmaker')
      return { ...shown, deadlines: null };
    const [rawKeep, editedKeep] = await Promise.all([
      this.settings.number('raw_retention_days'),
      this.settings.number('edited_retention_days'),
    ]);
    const { rawDue, editedDue } = dueTimes(
      job.startsAt,
      job.durationMinutes,
      rules,
    );
    const keptUntil = (days: number) =>
      new Date(job.startsAt!.getTime() + days * 86_400_000);
    return {
      ...shown,
      deadlines: {
        rawDue,
        editedDue,
        rawDeletesAt: keptUntil(rawKeep),
        editedDeletesAt: keptUntil(editedKeep),
      },
    };
  }

  /** Client, job, amount, advance and optional confirmation in one all-or-nothing step. */
  async create(user: AuthUser, body: CreateJobInput) {
    const phone = digits(body.client.phone);
    if (!phone)
      throw new BadRequestException("Enter the client's phone number");

    const id = await this.prisma.$transaction(async (tx) => {
      const client =
        (await findClientByPhone(tx, phone)) ??
        (await tx.client.create({
          data: {
            name: body.client.name.trim(),
            phone,
            whatsapp: digits(body.client.whatsapp) || phone,
            city: clean(body.client.city),
            createdById: user.id,
          },
        }));

      const j = body.job;
      const job = await tx.job.create({
        data: {
          clientId: client.id,
          status: 'draft',
          city: j.city.trim(),
          area: clean(j.area),
          address: clean(j.address),
          mapsUrl: clean(j.maps_url),
          startsAt: j.starts_at ? new Date(j.starts_at) : null,
          durationMinutes: j.duration_minutes ?? null,
          onsiteContactName: clean(j.onsite_contact_name),
          onsiteContactPhone: digits(j.onsite_contact_phone) || null,
          brief: clean(j.brief),
          consent: j.consent ?? false,
          createdById: user.id,
        },
      });

      if (body.agreed_amount) {
        await tx.jobMoney.create({
          data: { jobId: job.id, agreedAmount: body.agreed_amount },
        });
        await this.audit.record(tx, user.id, 'insert', 'job_money', job.id, {
          agreedAmount: body.agreed_amount,
        });
      }
      if (body.advance) {
        const p = await tx.payment.create({
          data: {
            jobId: job.id,
            amount: body.advance.amount,
            method: body.advance.method,
            reference: clean(body.advance.reference),
            isAdvance: true,
            recordedById: user.id,
          },
        });
        await this.audit.record(tx, user.id, 'insert', 'payments', p.id, {
          jobId: job.id,
          amount: body.advance.amount,
          isAdvance: true,
        });
      }
      if (body.confirm) await this.confirmIn(tx, user, job.id);
      return job.id;
    }, TX_OPTIONS);
    return this.get(user, id);
  }

  async update(user: AuthUser, id: string, body: UpdateJobInput) {
    const current = await this.prisma.job.findUnique({
      where: { id },
      select: { status: true },
    });
    if (!current) throw new NotFoundException('Job not found');
    if (
      !['lead', 'draft'].includes(current.status) &&
      (body.starts_at !== undefined || body.duration_minutes !== undefined)
    ) {
      throw new BadRequestException(
        'This job is confirmed. Use reschedule to change the date, time or duration.',
      );
    }
    await this.prisma.job.update({
      where: { id },
      data: {
        city: body.city?.trim(),
        area: body.area === undefined ? undefined : clean(body.area),
        address: body.address === undefined ? undefined : clean(body.address),
        mapsUrl: body.maps_url === undefined ? undefined : clean(body.maps_url),
        startsAt:
          body.starts_at === undefined
            ? undefined
            : body.starts_at
              ? new Date(body.starts_at)
              : null,
        durationMinutes: body.duration_minutes,
        brief: body.brief === undefined ? undefined : clean(body.brief),
        onsiteContactName:
          body.onsite_contact_name === undefined
            ? undefined
            : clean(body.onsite_contact_name),
        onsiteContactPhone:
          body.onsite_contact_phone === undefined
            ? undefined
            : digits(body.onsite_contact_phone) || null,
        consent: body.consent,
      },
    });
    return this.get(user, id);
  }

  /** Set or change the agreed amount while the job is a lead or draft (it is locked after confirmation). */
  async setAgreedAmount(user: AuthUser, id: string, amount: number) {
    const job = await this.prisma.job.findUnique({
      where: { id },
      select: { status: true },
    });
    if (!job) throw new NotFoundException('Job not found');
    if (!['lead', 'draft'].includes(job.status)) {
      throw new BadRequestException(
        'Agreed amount is locked after confirmation. Request a price change instead.',
      );
    }
    await this.prisma.jobMoney.upsert({
      where: { jobId: id },
      create: { jobId: id, agreedAmount: amount },
      update: { agreedAmount: amount },
    });
    await this.audit.record(this.prisma, user.id, 'update', 'job_money', id, {
      agreedAmount: amount,
    });
    return this.get(user, id);
  }

  /** A job can only be confirmed with consent, a date, an agreed amount and an advance payment. */
  async confirm(user: AuthUser, id: string) {
    await this.prisma.$transaction(
      (tx) => this.confirmIn(tx, user, id),
      TX_OPTIONS,
    );
    return this.get(user, id);
  }

  private async confirmIn(tx: Db, user: AuthUser, id: string) {
    await this.booking.lockJob(tx, id);
    const job = await tx.job.findUnique({
      where: { id },
      include: { money: true },
    });
    if (!job) throw new NotFoundException('Job not found');
    const code = jobCode(job.number);
    if (!['lead', 'draft'].includes(job.status))
      throw new BadRequestException(`Job ${code} is already ${job.status}`);
    if (!job.consent)
      throw new BadRequestException(
        "Record the client's consent before confirming",
      );
    if (!job.startsAt || !job.durationMinutes)
      throw new BadRequestException(
        'Set the shoot date, time and duration first',
      );
    if (!job.money)
      throw new BadRequestException('Enter the agreed amount first');
    if (!(await tx.payment.count({ where: { jobId: id, isAdvance: true } }))) {
      throw new BadRequestException(
        'An advance payment is required to confirm a job',
      );
    }
    const confirmed = await this.workflow.transition(
      tx,
      id,
      'confirmed',
      user.id,
      { confirmedAt: new Date() },
    );
    await this.notices.toRoles(
      tx,
      ['ops', 'admin'],
      'New job to assign',
      `${code} · Shoot on ${stamp(job.startsAt)}.`,
      `/jobs/view?id=${id}`,
    );
    return confirmed;
  }

  /** Why a confirmed job has nobody: the latest booking that was declined, dropped or released. */
  private async lastRelease(jobId: string) {
    const last = await this.prisma.assignment.findFirst({
      where: { jobId, status: { in: ['declined', 'cancelled'] } },
      orderBy: { respondedAt: { sort: 'desc', nulls: 'last' } },
      select: {
        reelmakerId: true,
        status: true,
        reason: true,
        respondedAt: true,
        reelmaker: { select: { fullName: true } },
      },
    });
    if (!last) return null;
    const moved = last.reason?.startsWith('Rescheduled')
      ? await this.prisma.auditLog.findFirst({
          where: { entity: 'jobs', entityId: jobId, action: 'reschedule' },
          orderBy: { id: 'desc' },
          select: { details: true },
        })
      : null;
    const times = moved?.details as { from?: string; to?: string } | undefined;
    return {
      reelmakerId: last.reelmakerId,
      reelmaker: last.reelmaker.fullName,
      status: last.status,
      reason: last.reason,
      at: last.respondedAt,
      movedFrom: times?.from ?? null,
      movedTo: times?.to ?? null,
    };
  }

  /**
   * Move a confirmed job to a new time. If the booked reelmaker is free then, the booking moves with
   * the job; otherwise it is released, the job goes back to Confirmed and Operations is told to reassign.
   */
  async reschedule(user: AuthUser, id: string, body: RescheduleInput) {
    await this.prisma.$transaction(async (tx) => {
      await this.booking.lockJob(tx, id);
      const job = await tx.job.findUnique({ where: { id } });
      if (!job) throw new NotFoundException('Job not found');
      const code = jobCode(job.number);
      if (!['confirmed', 'assigned', 'accepted'].includes(job.status)) {
        throw new BadRequestException(
          `Job ${code} cannot be rescheduled while ${job.status}`,
        );
      }

      const from = job.startsAt;
      const moved = await tx.job.update({
        where: { id },
        data: {
          startsAt: new Date(body.starts_at),
          durationMinutes: body.duration_minutes ?? job.durationMinutes,
        },
      });
      const w = windowOf(moved)!;
      const when = stamp(moved.startsAt!);
      // Every live reelmaker on the job is checked against the new time. Each one who is still free moves with the job.
      const bookings = await tx.assignment.findMany({
        where: { jobId: id, status: { in: [...LIVE] } },
      });
      let movedCount = 0;
      let released = 0;
      for (const booking of bookings) {
        await this.booking.lockReelmaker(tx, booking.reelmakerId);
        if (
          !(await this.booking.onLeave(tx, booking.reelmakerId, w)) &&
          !(await this.booking.clash(tx, booking.reelmakerId, w, id))
        ) {
          await tx.assignment.update({
            where: { id: booking.id },
            data: { startsAt: w.start, endsAt: w.end },
          });
          movedCount += 1;
          await this.notices.toUser(
            tx,
            booking.reelmakerId,
            'Shoot rescheduled',
            `${code} is now ${when}`,
            `/m/shoot?id=${id}`,
          );
        } else {
          await tx.assignment.update({
            where: { id: booking.id },
            data: {
              status: 'cancelled',
              reason: 'Rescheduled: reelmaker not free at the new time',
              respondedAt: new Date(),
            },
          });
          released += 1;
          await this.audit.record(
            tx,
            null,
            'release',
            'assignments',
            booking.id,
            { jobId: id, date: booking.startsAt },
          );
          await this.notices.toUser(
            tx,
            booking.reelmakerId,
            'Shoot moved, booking released',
            `${code} moved to ${when}`,
          );
          await this.notices.toRoles(
            tx,
            ['ops', 'admin'],
            'Job rescheduled',
            `${code} · Moved to ${istDayMonth(moved.startsAt!)}. Needs a reelmaker.`,
            `/jobs/view?id=${id}`,
          );
        }
      }
      if (released > 0) await syncJobStatus(tx, this.workflow, id, user.id);
      await this.audit.record(tx, user.id, 'reschedule', 'jobs', id, {
        code,
        from,
        to: moved.startsAt,
        reason: body.reason ?? null,
        bookingsMoved: movedCount,
        bookingsReleased: released,
      });
    }, TX_OPTIONS);
    return this.get(user, id);
  }

  /** Operations releases reviewed work. Paid straight away when nothing is owed. */
  async release(user: AuthUser, id: string) {
    await this.prisma.$transaction(async (tx) => {
      await this.booking.lockJob(tx, id);
      const job = await tx.job.findUnique({
        where: { id },
        select: { status: true },
      });
      if (!job) throw new NotFoundException('Job not found');
      if (job.status !== 'uploaded')
        throw new BadRequestException('Only uploaded jobs can be released');
      const balance = await this.money.balance(tx, id);
      const paid = !!balance && balance.lte(0);
      await this.workflow.transition(
        tx,
        id,
        paid ? 'paid' : 'released',
        user.id,
        { releasedAt: new Date() },
      );
      if (paid) await this.money.tellPaid(tx, id);
    }, TX_OPTIONS);
    return this.get(user, id);
  }

  /** Repeat clients are matched by phone, so the new-job form can fill itself in. */
  async clientByPhone(phone: string) {
    const d = digits(phone);
    if (d.length < 6) throw new BadRequestException('Enter the phone number');
    const client = await findClientByPhone(this.prisma, d);
    if (!client) return null;
    const { id, name, whatsapp, city, address, mapsUrl, contactName } = client;
    return {
      id,
      name,
      phone: client.phone,
      whatsapp,
      city,
      address,
      mapsUrl,
      contactName,
    };
  }
}
