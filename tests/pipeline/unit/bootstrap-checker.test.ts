/**
 * Unit tests for BootstrapChecker (requirement 4.1)
 */
import { execSync } from 'child_process';
import { BootstrapChecker } from '../../../pipeline/deploy/BootstrapChecker';

// Nothing in this file may run a real command
jest.mock('child_process', () => ({ execSync: jest.fn() }));
jest.mock('../../../pipeline/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const run = execSync as unknown as jest.Mock;
const checker = new BootstrapChecker();
const check = () => checker.checkBootstrap('000000000000', 'us-east-1');
beforeEach(() => run.mockReset());

test('an account with a recent setup passes', async () => {
  run.mockReturnValueOnce('UPDATE_COMPLETE\n').mockReturnValueOnce('21\n');
  expect(await check()).toEqual({ success: true, version: 21 });
  expect(run.mock.calls.map(([command]) => command).join()).toContain('--region us-east-1');
});

test('an account that was never set up is refused without asking for its version', async () => {
  run.mockReturnValueOnce('NOT_FOUND\n');
  expect(await check()).toMatchObject({ success: false, version: 0, error: expect.stringContaining('not bootstrapped') });
  expect(run).toHaveBeenCalledTimes(1);
});

test('an old setup is refused with both versions named', async () => {
  run.mockReturnValueOnce('CREATE_COMPLETE').mockReturnValueOnce('5');
  expect(await check()).toEqual({ success: false, version: 5, error: 'Bootstrap version 5 is below required version 6' });
});

test('a command that fails counts as not set up', async () => {
  run.mockImplementation(() => { throw new Error('aws not found'); });
  expect((await check()).success).toBe(false);
  expect(await checker.getBootstrapVersion('000000000000', 'us-east-1')).toBe(0);
});

test('a version that is not a number counts as none', async () => {
  run.mockReturnValue('None');
  expect(await checker.getBootstrapVersion('000000000000', 'us-east-1')).toBe(0);
});

test('version 6 is the lowest one accepted', () => {
  expect(checker.requiresBootstrap()).toBe(true);
  expect(checker.requiresBootstrap(6, 5)).toBe(true);
  expect(checker.requiresBootstrap(6, 6)).toBe(false);
});
