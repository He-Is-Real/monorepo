const HOUR = 3_600_000;
const SERVER = Date.parse('2026-12-15T12:00:00Z');

let date: number;
let running: number;
let clock: typeof import('./server-clock');
beforeEach(() => {
  jest.resetModules();
  clock = jest.requireActual('./server-clock');
  running = 5_000;
  jest.spyOn(Date, 'now').mockImplementation(() => date);
  jest.spyOn(performance, 'now').mockImplementation(() => running);
});
afterEach(() => jest.restoreAllMocks());

it('is the device’s clock until a page has said', () => {
  date = SERVER - 8 * HOUR;
  expect(clock.timeByServer()).toBe(date);
});

it.each([
  ['slow', -8],
  ['right', 0],
  ['fast', 8],
])(
  'on a device whose clock is %s, counts time asleep from the page’s own time',
  (_, hours) => {
    date = SERVER + hours * HOUR;
    clock.pageSentAt(SERVER);
    expect(clock.timeByServer()).toBe(SERVER);
    date += 7 * HOUR; // asleep: only the device's clock went on
    expect(clock.timeByServer()).toBe(SERVER + 7 * HOUR);
  },
);

it('still counts the time passed when the device’s clock is put back meanwhile', () => {
  date = SERVER + 8 * HOUR;
  clock.pageSentAt(SERVER);
  date = SERVER + HOUR;
  running += HOUR;
  expect(clock.timeByServer()).toBe(SERVER + HOUR);
});

it('goes by the newest page, never an older one shown again', () => {
  date = SERVER;
  clock.pageSentAt(SERVER);
  date += 2 * HOUR;
  clock.pageSentAt(SERVER);
  expect(clock.timeByServer()).toBe(SERVER + 2 * HOUR);
  date += 5 * HOUR; // the device's clock put right, hours forward
  clock.pageSentAt(SERVER + 3 * HOUR);
  expect(clock.timeByServer()).toBe(SERVER + 3 * HOUR);
});
