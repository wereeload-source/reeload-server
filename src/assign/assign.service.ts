import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../common/audit.service.js';
import { jobCode } from '../common/job-code.js';
import { NoticesService } from '../common/notices.service.js';
import {
  istClock,
  istDate,
  istDayStart,
  istMonthRange,
  istStamp,
} from '../common/time.js';
import { extraMinutes, minutesBetween } from '../shoots/hours.js';
import type { AuthUser } from '../common/types.js';
import { WorkflowService } from '../common/workflow.service.js';
import { TX_OPTIONS } from '../prisma/db.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import type {
  AssignJobInput,
  CancelAssignmentInput,
  LeaveInputT,
  LeaveQueryInput,
  QueueQueryInput,
  ReelmakersQueryInput,
} from './assign.schemas.js';
import {
  BookingService,
  LIVE,
  syncJobStatus,
  windowOf,
  type Window,
} from './booking.service.js';

@Injectable()
export class AssignService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly booking: BookingService,
    private readonly audit: AuditService,
    private readonly notices: NoticesService,
    private readonly workflow: WorkflowService,
    private readonly settings: SettingsService,
  ) {}

  /**
   * Confirmed jobs nobody holds, soonest first. `flagged` means the shoot is closer than the
   * "unassigned_flag_hours" setting. A job a reelmaker declined or dropped out of comes back with the reason.
   */
  async queue(q: QueueQueryInput = { view: 'all' }) {
    const flagHours = await this.settings.number('unassigned_flag_hours');
    const now = Date.now();
    const jobs = await this.prisma.job.findMany({
      where: {
        status: 'confirmed',
        assignments: { none: { status: { in: [...LIVE] } } },
      },
      include: {
        client: { select: { name: true } },
        assignments: {
          where: { status: { in: ['declined', 'cancelled'] } },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            status: true,
            reason: true,
            respondedAt: true,
            createdAt: true,
            reelmaker: { select: { fullName: true } },
          },
        },
      },
      orderBy: { startsAt: { sort: 'asc', nulls: 'last' } },
    });
    const unassigned = jobs.map((j) => {
      const last = j.assignments[0];
      const { assignments: _a, client, ...job } = j;
      return {
        ...job,
        code: jobCode(j.number),
        clientName: client.name,
        flagged:
          j.startsAt !== null &&
          j.startsAt.getTime() < now + flagHours * 3_600_000,
        hoursToStart: j.startsAt
          ? (j.startsAt.getTime() - now) / 3_600_000
          : null,
        lastRelease: last
          ? {
              reelmaker: last.reelmaker.fullName,
              status: last.status,
              reason: last.reason,
              at: last.respondedAt ?? last.createdAt,
            }
          : null,
      };
    });

    const within = (days: number) => (j: (typeof unassigned)[number]) =>
      j.startsAt !== null && j.startsAt.getTime() < now + days * 86_400_000;
    const views = { all: () => true, '48h': within(2), week: within(7) };
    const text = q.q?.toLowerCase();
    const shown = unassigned
      .filter(views[q.view])
      .filter((j) => !q.days || within(q.days)(j))
      .filter((j) => !q.city || j.city === q.city)
      .filter(
        (j) =>
          !text ||
          [j.code, j.clientName, j.area, j.city].some((v) =>
            v?.toLowerCase().includes(text),
          ),
      );

    const waiting = await this.prisma.assignment.findMany({
      where: { status: 'pending', job: { status: 'assigned' } },
      include: {
        job: { include: { client: { select: { name: true } } } },
        reelmaker: { select: { fullName: true } },
      },
      orderBy: { startsAt: 'asc' },
    });
    return {
      unassigned: shown,
      // The counts and cities cover the whole queue, whatever the filters show.
      counts: {
        all: unassigned.length,
        within48h: unassigned.filter(within(2)).length,
        week: unassigned.filter(within(7)).length,
      },
      cities: [...new Set(unassigned.map((j) => j.city))].sort(),
      flagged: unassigned.filter((j) => j.flagged).length,
      awaitingReply: waiting.map((a) => ({
        id: a.job.id,
        code: jobCode(a.job.number),
        city: a.job.city,
        startsAt: a.job.startsAt,
        clientName: a.job.client.name,
        assignmentId: a.id,
        reelmakerId: a.reelmakerId,
        reelmaker: a.reelmaker.fullName,
        assignedAt: a.createdAt,
      })),
    };
  }

  /** Every active reelmaker with how they stand for the job's time: free, busy or on leave. Free ones in the job's city first. */
  async candidates(jobId: string) {
    const job = await this.prisma.job.findUnique({ where: { id: jobId } });
    if (!job) throw new NotFoundException('Job not found');
    const w = windowOf(job);
    // "Shoots in the next 7 days" counts from midnight IST today.
    const weekStart = istDayStart();
    const weekEnd = new Date(weekStart.getTime() + 7 * 86_400_000);
    const month = istMonthRange(
      istDate(job.startsAt ?? new Date()).slice(0, 7),
    );
    const monthFrom = new Date(month.from);
    const monthTo = new Date(month.to);

    const people = await this.prisma.user.findMany({
      where: { role: 'reelmaker', active: true, reelmaker: { isNot: null } },
      select: {
        id: true,
        fullName: true,
        phone: true,
        reelmaker: { select: { kind: true, baseCity: true } },
        leave: w
          ? {
              where: { startsAt: { lt: w.end }, endsAt: { gt: w.start } },
              select: { id: true },
            }
          : false,
        assignments: {
          where: { status: { in: [...LIVE] } },
          select: { jobId: true, startsAt: true, endsAt: true },
        },
      },
    });

    // Who already said no to this shoot, or left it: shown apart from the free ones.
    const gone = await this.prisma.assignment.findMany({
      where: { jobId, status: { in: ['declined', 'cancelled'] } },
      select: { reelmakerId: true, status: true, reason: true },
    });
    const left = new Map<string, 'declined' | 'dropped'>();
    for (const g of gone) {
      if (g.status === 'declined') left.set(g.reelmakerId, 'declined');
      else if (g.reason?.startsWith('Dropped out'))
        left.set(g.reelmakerId, 'dropped');
    }

    const rank = { free: 0, busy: 1, leave: 2 } as const;
    return people
      .map((p) => {
        const onLeave = w ? (p.leave?.length ?? 0) > 0 : false;
        const clash = w
          ? p.assignments.find(
              (a) =>
                a.jobId !== jobId && a.startsAt < w.end && a.endsAt > w.start,
            )
          : undefined;
        const busy = !!clash;
        return {
          id: p.id,
          fullName: p.fullName,
          phone: p.phone,
          kind: p.reelmaker!.kind,
          baseCity: p.reelmaker!.baseCity,
          sameCity:
            p.reelmaker!.baseCity.toLowerCase() === job.city.toLowerCase(),
          availability: (onLeave
            ? 'leave'
            : busy
              ? 'busy'
              : 'free') as keyof typeof rank,
          shootsNext7Days: p.assignments.filter(
            (a) => a.startsAt >= weekStart && a.startsAt < weekEnd,
          ).length,
          monthMinutes: p.assignments
            .filter((a) => a.startsAt >= monthFrom && a.startsAt < monthTo)
            .reduce((s, a) => s + minutesBetween(a.startsAt, a.endsAt), 0),
          busyFrom: clash?.startsAt ?? null,
          busyTo: clash?.endsAt ?? null,
          leftThisJob: left.get(p.id) ?? null,
        };
      })
      .sort(
        (a, b) =>
          rank[a.availability] - rank[b.availability] ||
          Number(b.sameCity) - Number(a.sameCity) ||
          a.fullName.localeCompare(b.fullName),
      );
  }

  /**
   * Operations books a reelmaker on a job. One job can have several reelmakers: this adds one alongside
   * the others. `replace: true` cancels the live bookings first (a reassignment).
   * The job is locked first, so two assignments on the same job run one after the other.
   */
  async assign(user: AuthUser, jobId: string, body: AssignJobInput) {
    return this.prisma.$transaction(async (tx) => {
      await this.booking.lockJob(tx, jobId);
      await this.booking.lockReelmaker(tx, body.reelmaker_id);

      const job = await tx.job.findUnique({ where: { id: jobId } });
      if (!job) throw new NotFoundException('Job not found');
      const code = jobCode(job.number);
      if (!['confirmed', 'assigned', 'accepted'].includes(job.status)) {
        throw new BadRequestException(
          `Job ${code} cannot be assigned while ${job.status}`,
        );
      }
      const reelmaker = await tx.user.findFirst({
        where: { id: body.reelmaker_id, role: 'reelmaker', active: true },
        select: { id: true, fullName: true },
      });
      if (!reelmaker) throw new BadRequestException('Not an active reelmaker');

      const w = windowOf(job);
      if (!w)
        throw new BadRequestException(
          'Set the shoot date, time and duration first',
        );
      if (await this.booking.onLeave(tx, reelmaker.id, w))
        throw new ConflictException('Reelmaker is on leave at this time');

      const sameReelmaker = await tx.assignment.findFirst({
        where: { jobId, reelmakerId: reelmaker.id, status: { in: [...LIVE] } },
        select: { id: true },
      });
      if (sameReelmaker)
        throw new ConflictException(
          'This reelmaker is already booked on this job',
        );

      if (body.replace) {
        await tx.assignment.updateMany({
          where: { jobId, status: { in: [...LIVE] } },
          data: {
            status: 'cancelled',
            reason: body.reason ?? 'Reassigned',
            respondedAt: new Date(),
          },
        });
      }
      const taken = await this.booking.clash(tx, reelmaker.id, w);
      if (taken)
        throw new ConflictException(
          `${reelmaker.fullName} was just booked for ${istClock(taken.startsAt)} – ${istClock(taken.endsAt)} on ${jobCode(taken.job.number)}. Overlapping bookings are not allowed, so choose someone else.`,
        );

      const row = await tx.assignment.create({
        data: {
          jobId,
          reelmakerId: reelmaker.id,
          startsAt: w.start,
          endsAt: w.end,
          assignedById: user.id,
        },
      });
      await syncJobStatus(tx, this.workflow, jobId, user.id);
      await this.audit.record(tx, user.id, 'insert', 'assignments', row.id, {
        jobId,
        reelmakerId: reelmaker.id,
        replace: body.replace ?? false,
      });
      await this.notices.toUser(
        tx,
        reelmaker.id,
        'New shoot request',
        `${code} on ${istStamp(w.start)}`,
        `/m/shoot?id=${jobId}`,
      );
      return row;
    }, TX_OPTIONS);
  }

  /** Operations removes one reelmaker from a job, and says why. The others stay booked. */
  async cancelAssignment(
    user: AuthUser,
    assignmentId: string,
    body: CancelAssignmentInput,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.assignment.findUnique({
        where: { id: assignmentId },
        select: {
          jobId: true,
          status: true,
          reelmakerId: true,
          job: { select: { number: true } },
        },
      });
      if (!found) throw new NotFoundException('Booking not found');
      await this.booking.lockJob(tx, found.jobId);
      const row = await tx.assignment.findUniqueOrThrow({
        where: { id: assignmentId },
      });
      if (!(LIVE as readonly string[]).includes(row.status))
        throw new BadRequestException(`This booking is already ${row.status}`);

      const updated = await tx.assignment.update({
        where: { id: assignmentId },
        data: {
          status: 'cancelled',
          reason: body.reason,
          respondedAt: new Date(),
        },
      });
      await syncJobStatus(tx, this.workflow, found.jobId, user.id);
      const code = jobCode(found.job.number);
      await this.notices.toUser(
        tx,
        found.reelmakerId,
        'Shoot booking removed',
        `${code}: ${body.reason}`,
      );
      await this.audit.record(
        tx,
        user.id,
        'update',
        'assignments',
        assignmentId,
        { jobId: found.jobId, status: 'cancelled', reason: body.reason },
      );
      return updated;
    }, TX_OPTIONS);
  }

  /** Reelmakers with what the office needs at a glance: next shoot, hours this month and coming leave. */
  async reelmakers(q: ReelmakersQueryInput = { include_inactive: false }) {
    const now = new Date();
    const month = istMonthRange(istDate(now).slice(0, 7));
    const from = new Date(month.from);
    const to = new Date(month.to);
    const list = await this.prisma.user.findMany({
      where: {
        role: 'reelmaker',
        reelmaker: {
          is: {
            ...(q.kind ? { kind: q.kind } : {}),
            ...(q.city ? { baseCity: q.city } : {}),
          },
        },
        ...(q.include_inactive ? {} : { active: true }),
        ...(q.q ? { fullName: { contains: q.q, mode: 'insensitive' } } : {}),
      },
      select: {
        id: true,
        fullName: true,
        phone: true,
        active: true,
        reelmaker: { select: { kind: true, baseCity: true } },
        leave: {
          where: {
            endsAt: { gt: now },
            startsAt: { lt: new Date(now.getTime() + 7 * 86_400_000) },
          },
          orderBy: { startsAt: 'asc' },
          take: 1,
          select: { startsAt: true },
        },
        assignments: {
          where: {
            status: { in: [...LIVE] },
            OR: [
              { startsAt: { gte: from, lt: to } },
              { startsAt: { gte: now } },
            ],
          },
          orderBy: { startsAt: 'asc' },
          select: { jobId: true, status: true, startsAt: true, endsAt: true },
        },
      },
      orderBy: { fullName: 'asc' },
    });
    const accepted = list.flatMap((u) =>
      u.assignments.filter(
        (a) => a.status === 'accepted' && a.startsAt >= from && a.startsAt < to,
      ),
    );
    const extra = await extraMinutes(
      this.prisma,
      accepted.map((a) => a.jobId),
    );
    return list.map(({ reelmaker, leave, assignments, ...u }) => ({
      ...u,
      kind: reelmaker!.kind,
      baseCity: reelmaker!.baseCity,
      nextShootAt: assignments.find((a) => a.startsAt >= now)?.startsAt ?? null,
      monthMinutes: assignments
        .filter(
          (a) =>
            a.status === 'accepted' && a.startsAt >= from && a.startsAt < to,
        )
        .reduce(
          (s, a) =>
            s +
            minutesBetween(a.startsAt, a.endsAt) +
            (extra.get(a.jobId) ?? 0),
          0,
        ),
      leaveFrom: leave[0]?.startsAt ?? null,
    }));
  }

  /** Upcoming or past leave, with the number in each for the tabs. */
  async leave(q: LeaveQueryInput) {
    const now = new Date();
    const who = q.reelmaker_id ? { reelmakerId: q.reelmaker_id } : {};
    const upcoming = { ...who, endsAt: { gt: now } };
    const past = { ...who, endsAt: { lte: now } };
    const [rows, upcomingCount, pastCount] = await Promise.all([
      this.prisma.leave.findMany({
        where: q.when === 'past' ? past : upcoming,
        select: {
          id: true,
          reelmakerId: true,
          startsAt: true,
          endsAt: true,
          note: true,
          createdAt: true,
          createdById: true,
          reelmaker: { select: { fullName: true } },
        },
        orderBy: { startsAt: q.when === 'past' ? 'desc' : 'asc' },
        take: 300,
      }),
      this.prisma.leave.count({ where: upcoming }),
      this.prisma.leave.count({ where: past }),
    ]);
    const authors = new Map(
      (
        await this.prisma.user.findMany({
          where: { id: { in: rows.flatMap((r) => r.createdById ?? []) } },
          select: { id: true, fullName: true },
        })
      ).map((u) => [u.id, u.fullName]),
    );
    return {
      items: rows.map(({ reelmaker, createdById, ...l }) => ({
        ...l,
        fullName: reelmaker.fullName,
        addedByName: authors.get(createdById ?? '') ?? null,
      })),
      counts: { upcoming: upcomingCount, past: pastCount },
    };
  }

  /** Shoots already booked in this time stay where they are; Operations reassigns them from the job page. */
  async addLeave(user: AuthUser, body: LeaveInputT) {
    const w: Window = { start: new Date(body.from), end: new Date(body.to) };
    return this.prisma.$transaction(async (tx) => {
      await this.booking.lockReelmaker(tx, body.reelmaker_id);
      return tx.leave.create({
        data: {
          reelmakerId: body.reelmaker_id,
          startsAt: w.start,
          endsAt: w.end,
          note: body.note ?? null,
          createdById: user.id,
        },
        select: {
          id: true,
          reelmakerId: true,
          startsAt: true,
          endsAt: true,
          note: true,
        },
      });
    }, TX_OPTIONS);
  }

  async removeLeave(id: string) {
    const gone = await this.prisma.leave.deleteMany({ where: { id } });
    if (!gone.count) throw new NotFoundException('Leave not found');
    return { ok: true };
  }
}
