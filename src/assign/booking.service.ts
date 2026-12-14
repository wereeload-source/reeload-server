import { Injectable } from '@nestjs/common';
import type { WorkflowService } from '../common/workflow.service.js';
import type { Db } from '../prisma/db.js';
import { lock } from '../prisma/locks.js';

export interface Window {
  start: Date;
  end: Date;
}

/** Assignments that still hold a reelmaker: waiting for their answer, or accepted. */
export const LIVE = ['pending', 'accepted'] as const;

/** A job's booked window, or null while its date or duration is not set. */
export function windowOf(job: {
  startsAt: Date | null;
  durationMinutes: number | null;
}): Window | null {
  if (!job.startsAt || !job.durationMinutes) return null;
  return {
    start: job.startsAt,
    end: new Date(job.startsAt.getTime() + job.durationMinutes * 60_000),
  };
}

/** Job statuses that follow the bookings. Later statuses (reached, uploaded, ...) are never changed by them. */
const BOOKING_STATUSES = ['confirmed', 'assigned', 'accepted'];

/** accepted once anyone accepted; assigned while someone is waiting to answer; otherwise confirmed. */
export function bookedStatus(
  live: readonly { status: string }[],
): 'confirmed' | 'assigned' | 'accepted' {
  if (live.some((a) => a.status === 'accepted')) return 'accepted';
  if (live.some((a) => a.status === 'pending')) return 'assigned';
  return 'confirmed';
}

/** Sets the job's status from its live bookings, if it is still before the shoot. Call it after any booking changes. */
export async function syncJobStatus(
  db: Db,
  workflow: WorkflowService,
  jobId: string,
  actorId: string | null,
): Promise<void> {
  const job = await db.job.findUniqueOrThrow({
    where: { id: jobId },
    select: { status: true },
  });
  if (!BOOKING_STATUSES.includes(job.status)) return;
  const live = await db.assignment.findMany({
    where: { jobId, status: { in: [...LIVE] } },
    select: { status: true },
  });
  await workflow.transition(db, jobId, bookedStatus(live), actorId);
}

/**
 * No double booking. A reelmaker's bookings are checked and written under a lock on that reelmaker,
 * so two assignments at the same moment cannot both pass the overlap check.
 */
@Injectable()
export class BookingService {
  lockReelmaker(tx: Db, reelmakerId: string): Promise<void> {
    return lock(tx, `reelmaker:${reelmakerId}`);
  }

  lockJob(tx: Db, jobId: string): Promise<void> {
    return lock(tx, `job:${jobId}`);
  }

  async onLeave(tx: Db, reelmakerId: string, w: Window): Promise<boolean> {
    const hit = await tx.leave.findFirst({
      where: { reelmakerId, startsAt: { lt: w.end }, endsAt: { gt: w.start } },
      select: { id: true },
    });
    return hit !== null;
  }

  /** Another live booking that overlaps the window (the job being moved or assigned is ignored). */
  clash(tx: Db, reelmakerId: string, w: Window, exceptJobId?: string) {
    return tx.assignment.findFirst({
      where: {
        reelmakerId,
        status: { in: [...LIVE] },
        startsAt: { lt: w.end },
        endsAt: { gt: w.start },
        ...(exceptJobId ? { jobId: { not: exceptJobId } } : {}),
      },
      select: {
        id: true,
        startsAt: true,
        endsAt: true,
        job: { select: { number: true } },
      },
    });
  }
}
