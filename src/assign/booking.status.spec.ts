import { bookedStatus } from './booking.service.js';

describe('bookedStatus', () => {
  it('is confirmed when no reelmaker is live on the job', () => {
    expect(bookedStatus([])).toBe('confirmed');
  });

  it('is assigned while someone is waiting to answer', () => {
    expect(bookedStatus([{ status: 'pending' }])).toBe('assigned');
    expect(bookedStatus([{ status: 'pending' }, { status: 'pending' }])).toBe(
      'assigned',
    );
  });

  it('is accepted once anyone accepts, even while others are still pending', () => {
    expect(bookedStatus([{ status: 'accepted' }])).toBe('accepted');
    expect(bookedStatus([{ status: 'pending' }, { status: 'accepted' }])).toBe(
      'accepted',
    );
  });
});
