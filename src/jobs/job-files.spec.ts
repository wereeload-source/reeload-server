import { describe, expect, it } from 'vitest';
import { filesState, type FilesFacts } from './job-files.js';

const rules = { rawHours: 24, editedDays: 3 };
const start = new Date('2026-12-10T05:00:00Z');
const base: FilesFacts = {
  status: 'reached',
  startsAt: start,
  durationMinutes: 120,
  uploadKinds: [],
  checkinWaiting: false,
  liveLink: false,
};
/** Hours after the shoot ended. */
const after = (h: number) => start.getTime() + (2 + h) * 3_600_000;

describe('filesState', () => {
  it('says nothing while the files are not due yet', () => {
    expect(filesState(base, rules, after(1))).toBeNull();
  });
  it('puts late raw files before anything else', () => {
    expect(
      filesState({ ...base, checkinWaiting: true }, rules, after(41)),
    ).toEqual({ kind: 'raw_late', hoursLate: 17 });
  });
  it('reports late edited files once the raw ones are in', () => {
    expect(
      filesState({ ...base, uploadKinds: ['raw'] }, rules, after(94)),
    ).toEqual({ kind: 'edited_late', hoursLate: 22 });
  });
  it('flags a waiting check-in, work to review and a missing link', () => {
    expect(
      filesState({ ...base, checkinWaiting: true }, rules, after(0))?.kind,
    ).toBe('checkin_waiting');
    expect(
      filesState({ ...base, status: 'uploaded' }, rules, after(1))?.kind,
    ).toBe('ready_for_review');
    expect(
      filesState({ ...base, status: 'paid' }, rules, after(99))?.kind,
    ).toBe('link_not_sent');
    expect(
      filesState({ ...base, status: 'paid', liveLink: true }, rules, after(99)),
    ).toBeNull();
  });
});
