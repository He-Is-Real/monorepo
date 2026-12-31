import { pageSentAt } from '@/lib/server-clock';
import { tabDate } from './admin-texts';

describe('the date on a text’s tab in the admin editor', () => {
  afterEach(() => jest.useRealTimers());

  it('says the year unless it is this year by our server’s clock, whatever the device’s is set to', () => {
    // Our server: 2026. The device, a year fast: 2027.
    jest.useFakeTimers().setSystemTime(new Date('2027-11-01T12:00:00Z'));
    pageSentAt(Date.parse('2026-11-01T12:00:00Z'));
    expect(tabDate('2026-10-31T12:00:00Z')).not.toMatch(/20\d\d/);
    expect(tabDate('2027-10-31T12:00:00Z')).toMatch(/2027/);
  });
});
