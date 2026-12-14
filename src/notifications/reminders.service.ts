import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { OPS_RELEASE_AFTER_MS } from '../checkin/checkin.rules.js';
import { jobCode } from '../common/job-code.js';
import { NoticesService } from '../common/notices.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ReviewService } from '../review/review.service.js';

/** Notices that nothing a person does triggers: a check-in left waiting, and uploads past their deadline. */
@Injectable()
export class RemindersService {
  private readonly log = new Logger(RemindersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notices: NoticesService,
    private readonly review: ReviewService,
  ) {}

  @Cron('* * * * *')
  async scheduled(): Promise<void> {
    try {
      await this.sweep();
    } catch (e) {
      this.log.error(`Reminders failed: ${(e as Error).message}`);
    }
  }

  async sweep(now = Date.now()) {
    await this.waitingCheckins(now);
    await this.overdueUploads(now);
  }

  private async waitingCheckins(now: number) {
    const waiting = await this.prisma.checkin.findMany({
      where: {
        verifiedAt: null,
        requestedAt: { lte: new Date(now - OPS_RELEASE_AFTER_MS) },
        job: { status: 'accepted' },
      },
      select: {
        jobId: true,
        reelmakerId: true,
        job: {
          select: {
            number: true,
            assignments: {
              where: { status: 'accepted' },
              select: { reelmakerId: true },
            },
          },
        },
        reelmaker: { select: { fullName: true } },
      },
    });
    for (const c of waiting) {
      // Someone taken off the shoot after tapping Reached is no longer waiting.
      if (!c.job.assignments.some((a) => a.reelmakerId === c.reelmakerId))
        continue;
      await this.once(
        'Check-in needs approval',
        `${jobCode(c.job.number)} · ${c.reelmaker.fullName} has waited more than 5 minutes.`,
        c.jobId,
      );
    }
  }

  private async overdueUploads(now: number) {
    const { items } = await this.review.queue({ view: 'overdue' });
    for (const row of items) {
      if (!row.reelmakerId) continue;
      const [title, due] = row.rawOverdue
        ? (['Raw files overdue', row.rawDue] as const)
        : (['Edited reels overdue', row.editedDue] as const);
      const hours = Math.max(1, Math.floor((now - due.getTime()) / 3_600_000));
      await this.once(
        title,
        `${row.code} · ${row.clientName} is ${hours} h late.`,
        row.id,
      );
    }
  }

  /** Each reminder is sent one time for a job. */
  private async once(title: string, body: string, jobId: string) {
    const link = `/jobs/view?id=${jobId}`;
    const told = await this.prisma.notification.findFirst({
      where: { title, link },
      select: { id: true },
    });
    if (!told)
      await this.notices.toRoles(
        this.prisma,
        ['ops', 'admin'],
        title,
        body,
        link,
      );
  }
}
