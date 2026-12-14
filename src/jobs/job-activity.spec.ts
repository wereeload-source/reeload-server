import { activityKind, describeActivity } from './job-activity.js';

const row = (
  entity: string,
  action: string,
  details: Record<string, unknown> = {},
  reelmaker: string | null = null,
) => ({ entity, action, details, reelmaker });

describe('job activity', () => {
  it('says which days a shoot moved between', () => {
    expect(
      describeActivity(
        row('jobs', 'reschedule', {
          from: '2026-12-16T05:30:00Z',
          to: '2026-12-19T05:30:00Z',
        }),
      ),
    ).toBe('Rescheduled from 16 Dec to 19 Dec');
    expect(
      describeActivity(
        row('jobs', 'reschedule', {
          from: '2026-12-16T05:30:00Z',
          to: '2026-12-16T08:30:00Z',
        }),
      ),
    ).toBe('Shoot time changed on 16 Dec');
  });

  it('tells the arrival, the code sends and a released booking', () => {
    expect(
      describeActivity(row('jobs', 'arrived', { reelmaker: 'Meera Iyer' })),
    ).toBe('Meera Iyer tapped Reached / About to start');
    expect(describeActivity(row('jobs', 'code_sent', { send: 1, of: 3 }))).toBe(
      '6-digit code sent to the client’s WhatsApp (1 of 3)',
    );
    expect(
      describeActivity(
        row(
          'assignments',
          'release',
          { date: '2026-12-16T05:30:00Z' },
          'Sana Sheikh',
        ),
      ),
    ).toBe('Sana Sheikh’s 16 Dec time released');
  });

  it('picks the icon kind, telling a decline from an accept', () => {
    expect(activityKind('update', 'assignments', { status: 'declined' })).toBe(
      'declined',
    );
    expect(activityKind('update', 'assignments', { status: 'accepted' })).toBe(
      'assignment',
    );
    expect(activityKind('insert', 'payments', {})).toBe('money');
    expect(activityKind('status', 'jobs', {})).toBe('job');
  });
});
