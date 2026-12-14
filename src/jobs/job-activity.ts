import { istDayMonth } from '../common/time.js';

/**
 * Turns audit rows into the plain sentences of a job's activity feed. Money sentences come only from
 * payment and price rows, which the service reads only for roles that may see money.
 */
export interface ActivityRow {
  action: string;
  entity: string;
  details: Record<string, unknown>;
  reelmaker: string | null;
}

const WORDS: Record<string, string> = {
  lead: 'Lead created',
  draft: 'Draft created',
  confirmed: 'Job confirmed',
  assigned: 'Waiting for the reelmaker to accept',
  accepted: 'Shoot accepted',
  reached: 'Reelmaker reached the shoot',
  uploaded: 'Files uploaded',
  released: 'Work released',
  paid: 'Marked as paid',
  delivered: 'Files delivered to the client',
  closed: 'Job closed',
  cancelled: 'Job cancelled',
};

const METHODS: Record<string, string> = {
  upi: 'UPI',
  bank_transfer: 'Bank transfer',
  cash: 'Cash',
};

function rescheduled(from: unknown, to: unknown): string {
  if (!from || !to) return 'Shoot rescheduled';
  const before = istDayMonth(new Date(String(from)));
  const after = istDayMonth(new Date(String(to)));
  return before === after
    ? `Shoot time changed on ${after}`
    : `Rescheduled from ${before} to ${after}`;
}

const rupees = (value: unknown) =>
  `₹${Math.abs(Number(value)).toLocaleString('en-IN')}`;
const signed = (value: unknown) =>
  `${Number(value) < 0 ? '−' : '+'}${rupees(value)}`;

export type ActivityKind =
  | 'assignment'
  | 'declined'
  | 'reschedule'
  | 'arrival'
  | 'code'
  | 'upload'
  | 'link'
  | 'money'
  | 'extra'
  | 'job';

export function activityKind(
  action: string,
  entity: string,
  details: Record<string, unknown>,
): ActivityKind {
  if (entity === 'assignments')
    return action === 'drop_out' || details.status === 'declined'
      ? 'declined'
      : 'assignment';
  if (entity === 'payments' || entity === 'price_changes') return 'money';
  if (entity === 'share_links') return 'link';
  if (entity === 'extra_time') return 'extra';
  if (action === 'reschedule') return 'reschedule';
  if (action === 'arrived') return 'arrival';
  if (action === 'code_sent') return 'code';
  if (action === 'upload') return 'upload';
  return 'job';
}

export function describeActivity(row: ActivityRow): string | null {
  const d = row.details;
  const who = row.reelmaker ?? 'the reelmaker';
  if (row.entity === 'assignments') {
    if (row.action === 'insert')
      return d.replace ? `Reassigned to ${who}` : `Assigned to ${who}`;
    if (row.action === 'drop_out') return `${who} dropped out`;
    if (row.action === 'release')
      return `${who}’s ${istDayMonth(new Date(String(d.date)))} time released`;
    if (d.status === 'accepted') return `${who} accepted the shoot`;
    if (d.status === 'declined') return `${who} declined the shoot`;
    return `${who} was removed from the shoot`;
  }
  if (row.entity === 'jobs') {
    if (row.action === 'status') return WORDS[String(d.to)] ?? null;
    if (row.action === 'reschedule') return rescheduled(d.from, d.to);
    if (row.action === 'arrived')
      return `${String(d.reelmaker)} tapped Reached / About to start`;
    if (row.action === 'code_sent')
      return `6-digit code sent to the client’s WhatsApp (${String(d.send)} of ${String(d.of)})`;
    if (row.action === 'send_back') return 'Work sent back for fixes';
    if (row.action === 'checkin') return 'Checked in at the shoot';
    if (row.action === 'checkin_release')
      return 'Check-in approved without the code';
    if (row.action === 'upload') return 'A file was uploaded';
    if (row.action === 'early_link')
      return 'Download link created before payment';
    return null;
  }
  if (row.entity === 'extra_time')
    return row.action === 'insert'
      ? `Extra time added (${String(d.minutes)} min)`
      : null;
  if (row.entity === 'payments') {
    const method = METHODS[String(d.method)];
    return [
      `${d.isAdvance ? 'Advance' : 'Payment'} ${rupees(d.amount)} recorded`,
      method,
      d.reference ? `Ref ${String(d.reference)}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  if (row.entity === 'price_changes') {
    if (row.action === 'insert')
      return [
        `Price change requested: ${signed(d.delta)}`,
        d.reason ? String(d.reason) : null,
      ]
        .filter(Boolean)
        .join(' · ');
    return `Price change ${String(d.status)}: ${signed(d.delta)}`;
  }
  if (row.entity === 'share_links')
    return row.action === 'insert'
      ? 'Download link created'
      : 'Download link revoked';
  return null;
}
