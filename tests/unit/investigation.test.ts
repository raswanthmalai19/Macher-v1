import { handler } from '../../lambda/investigation/index';

const investigate = (fraudScore: number, sessionId = 'call-1') =>
  handler({ sessionId, fraudScore, timestamp: 0, action: 'analyze' }, {} as any, () => undefined) as Promise<any>;

beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
afterEach(() => jest.restoreAllMocks());

test.each([
  [98, 100, 'BLOCK_AND_REPORT', 3],
  [90, 95, 'BLOCK_AND_REPORT', 3],
  [87, 90, 'BLOCK_AND_REPORT', 2],
  [70, 73, 'WARN_USER', 2],
  [69, 69, 'MONITOR', 1],
  [0, 0, 'MONITOR', 1],
])('a score of %i becomes %i: %s', async (score, enhancedScore, recommendation, indicators) => {
  const result = await investigate(score);
  expect(result).toMatchObject({ sessionId: 'call-1', enhancedScore, recommendation });
  expect(result.indicators).toHaveLength(indicators);
  expect(result.investigationId).toMatch(/^inv-call-1-\d+$/);
});

test('a failure is logged and passed on', async () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  jest.spyOn(Math, 'min').mockImplementation(() => { throw new Error('broken'); });
  await expect(investigate(95)).rejects.toThrow('broken');
  expect(error).toHaveBeenCalledTimes(1);
});
