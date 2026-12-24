/**
 * Unit tests for SmokeTestRunner (requirements 15.1 to 15.6)
 */
import { SmokeTest, SmokeTestRunner } from '../../../pipeline/test/SmokeTestRunner';

jest.mock('../../../pipeline/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const smoke = (over: Partial<SmokeTest> = {}): SmokeTest => ({
  name: 'health', endpoint: 'https://api.example.com/health', method: 'GET', expectedStatus: 200, timeout: 1000, retries: 3, ...over,
});
const answer = (status: number) => ({ status }) as Response;
let request: jest.SpyInstance;

beforeEach(() => {
  // Nothing in this file may reach the network, and waits between tries take no time
  request = jest.spyOn(global, 'fetch').mockResolvedValue(answer(200));
  jest.spyOn(global, 'setTimeout').mockImplementation(((next: () => void) => { next(); return 0; }) as any);
});
afterEach(() => jest.restoreAllMocks());

test('a page that recovers on the last try passes', async () => {
  request.mockResolvedValueOnce(answer(503)).mockRejectedValueOnce(new Error('no route'));
  expect(await new SmokeTestRunner().executeTest(smoke())).toEqual({ passed: true });
  expect(request).toHaveBeenCalledTimes(3);
});

test('a page that stays down fails with the last reason', async () => {
  request.mockResolvedValue(answer(500));
  expect(await new SmokeTestRunner().executeTest(smoke())).toEqual({ passed: false, error: 'Expected status 200, got 500' });
});

test('data and headers are sent along', async () => {
  await new SmokeTestRunner().executeTest(smoke({ method: 'POST', body: { a: 1 }, headers: { 'x-test': 'yes' } }));
  expect(request).toHaveBeenCalledWith('https://api.example.com/health', expect.objectContaining({
    method: 'POST', body: '{"a":1}', headers: { 'Content-Type': 'application/json', 'x-test': 'yes' },
  }));
});

test('a suite counts what passed and names what failed', async () => {
  request.mockImplementation(async (url: string) => answer(url.endsWith('/bad') ? 404 : 200));
  const result = await new SmokeTestRunner().executeTestSuite([smoke(), smoke({ name: 'bad', endpoint: 'https://api.example.com/bad' })]);
  expect(result).toMatchObject({ totalTests: 2, passed: 1, failed: 1, skipped: 0 });
  expect(result.failures).toEqual([expect.objectContaining({ testName: 'bad', errorMessage: 'Expected status 200, got 404' })]);
});

test('a suite that is out of time skips the rest', async () => {
  expect(await new SmokeTestRunner(0).executeTestSuite([smoke(), smoke()])).toMatchObject({ passed: 0, failed: 0, skipped: 2 });
  expect(request).not.toHaveBeenCalled();
});

test('the critical paths pass only when all three pages answer', async () => {
  const runner = new SmokeTestRunner();
  expect(await runner.validateCriticalPaths('https://api.example.com')).toBe(true);
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    'https://api.example.com/health', 'https://api.example.com/api/test', 'https://api.example.com/api/config',
  ]);
  request.mockImplementation(async (url: string) => answer(url.endsWith('/api/config') ? 500 : 200));
  expect(await runner.validateCriticalPaths('https://api.example.com')).toBe(false);
});

test('the default suite covers the five public pages', () => {
  const suite = SmokeTestRunner.createDefaultSuite('https://api.example.com');
  expect(suite).toHaveLength(5);
  suite.forEach((test) => expect(test.endpoint).toMatch(/^https:\/\/api\.example\.com\//));
});
