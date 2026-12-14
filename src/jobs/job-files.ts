/** When a shoot's files are due, and the one thing Operations should know about a job's files. Pure rules. */
export interface DueRules {
  rawHours: number;
  editedDays: number;
}

export type FilesKind =
  | 'raw_late'
  | 'edited_late'
  | 'checkin_waiting'
  | 'ready_for_review'
  | 'link_not_sent';

export interface FilesState {
  kind: FilesKind;
  /** Whole hours past the deadline, for the two late states. */
  hoursLate: number | null;
}

export interface FilesFacts {
  status: string;
  startsAt: Date | null;
  durationMinutes: number | null;
  /** Kinds of the finished uploads. */
  uploadKinds: readonly string[];
  checkinWaiting: boolean;
  liveLink: boolean;
}

/** Statuses in which the shoot's files can still be missing. */
export const AWAITING_FILES = ['accepted', 'reached', 'uploaded'] as const;

const HOUR = 3_600_000;

export function dueTimes(
  startsAt: Date,
  durationMinutes: number,
  rules: DueRules,
) {
  const endsAt = new Date(startsAt.getTime() + durationMinutes * 60_000);
  return {
    endsAt,
    rawDue: new Date(endsAt.getTime() + rules.rawHours * HOUR),
    editedDue: new Date(endsAt.getTime() + rules.editedDays * 24 * HOUR),
  };
}

export function filesState(
  job: FilesFacts,
  rules: DueRules,
  now: number,
): FilesState | null {
  const awaiting = (AWAITING_FILES as readonly string[]).includes(job.status);
  if (awaiting && job.startsAt && job.durationMinutes) {
    const due = dueTimes(job.startsAt, job.durationMinutes, rules);
    for (const [kind, deadline] of [
      ['raw', due.rawDue],
      ['edited', due.editedDue],
    ] as const) {
      if (!job.uploadKinds.includes(kind) && deadline.getTime() < now) {
        return {
          kind: `${kind}_late`,
          hoursLate: Math.max(1, Math.floor((now - deadline.getTime()) / HOUR)),
        };
      }
    }
  }
  if (job.checkinWaiting) return { kind: 'checkin_waiting', hoursLate: null };
  if (job.status === 'uploaded')
    return { kind: 'ready_for_review', hoursLate: null };
  if (job.status === 'paid' && !job.liveLink)
    return { kind: 'link_not_sent', hoursLate: null };
  return null;
}
