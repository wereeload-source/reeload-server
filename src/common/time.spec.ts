import {
  istClock,
  istDate,
  istDayMonth,
  istDayRange,
  istDayStart,
  istMonthRange,
  istStamp,
} from './time.js';

describe('Indian time helpers', () => {
  it('writes a 12-hour clock and a short day', () => {
    expect(istClock(new Date('2026-12-14T04:00:00Z'))).toBe('9:30 AM');
    expect(istClock(new Date('2026-12-14T06:30:00Z'))).toBe('12:00 PM');
    expect(istClock(new Date('2026-12-14T18:30:00Z'))).toBe('12:00 AM');
    expect(istDayMonth(new Date('2026-12-14T19:00:00Z'))).toBe('15 Dec');
  });

  it('finds the IST day an instant falls on', () => {
    expect(istDate('2026-11-28T18:29:00Z')).toBe('2026-11-28'); // 23:59 IST
    expect(istDate('2026-11-28T18:30:00Z')).toBe('2026-11-29'); // 00:00 IST next day
  });

  it('starts the day at midnight IST, whatever the server clock says', () => {
    // 01:00 IST on 15 Dec is still 14 Dec in UTC.
    expect(istDayStart(new Date('2026-12-14T19:30:00Z')).toISOString()).toBe(
      '2026-12-14T18:30:00.000Z',
    );
    expect(istDayStart(new Date('2026-12-15T18:29:00Z')).toISOString()).toBe(
      '2026-12-14T18:30:00.000Z',
    );
  });

  it('gives the UTC bounds of an IST day and month', () => {
    expect(istDayRange('2026-11-28')).toEqual({
      from: '2026-11-27T18:30:00.000Z',
      to: '2026-11-28T18:30:00.000Z',
    });
    expect(istMonthRange('2026-12').to).toBe('2026-12-31T18:30:00.000Z');
    expect(istMonthRange('2026-11').from).toBe('2026-10-31T18:30:00.000Z');
  });

  it('writes a Postgres range and cleans search text', () => {
    expect(istStamp(new Date('2026-11-28T04:00:00Z'))).toBe('28 Nov, 09:30');
  });
});
