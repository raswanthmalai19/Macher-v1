/**
 * Unit Tests for BlueGreenManager
 * Requirements: 13.1, 13.2, 13.4, 13.6
 */

import { execSync } from 'child_process';
import { BlueGreenManager } from '../../../pipeline/deploy/BlueGreenManager';
import { SmokeTestRunner } from '../../../pipeline/test/SmokeTestRunner';

// Nothing in this file may run a real command
jest.mock('child_process', () => ({ execSync: jest.fn() }));

jest.mock('../../../pipeline/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const run = execSync as unknown as jest.Mock;
const config = { stackName: 'Macher', environment: 'production', version: 'v1.0.0' };

describe('BlueGreenManager Unit Tests', () => {
  let manager: BlueGreenManager;

  beforeEach(() => {
    run.mockReset();
    manager = new BlueGreenManager();
  });

  test('should create green environment', async () => {
    run.mockReturnValue('Outputs:\nMacher-Green.ApiEndpoint = https://green.example.com\n');

    const result = await manager.createGreenEnvironment(config);

    expect(result.stackName).toBe('Macher-Green');
    expect(result.endpoint).toBe('https://green.example.com');
    expect(result.version).toBe('v1.0.0');
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0]).toContain('cdk deploy Macher-Green');
  });

  test('should pass on a failed green deployment', async () => {
    run.mockImplementation(() => {
      throw new Error('deploy failed');
    });

    await expect(manager.createGreenEnvironment(config)).rejects.toThrow('deploy failed');
  });

  test('should switch traffic from blue to green', async () => {
    await manager.switchTraffic('blue-stack', 'green-stack', 100);

    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0]).toContain('value=green-stack');
  });

  test('should flag metrics that call for a rollback', () => {
    const metrics = { errorRate: 15, latencyP99: 200, requestCount: 100, timestamp: new Date() };

    expect(manager.metricsExceedThresholds(metrics)).toBe(true);
    expect(manager.metricsExceedThresholds({ ...metrics, errorRate: 1 })).toBe(false);
    expect(manager.metricsExceedThresholds({ ...metrics, errorRate: 1, latencyP99: 5000 })).toBe(true);
  });

  test('should send traffic back to blue on rollback', async () => {
    const result = await manager.rollbackToBlue('blue-stack');

    expect(result).toMatchObject({ success: true, previousVersion: 'blue-stack' });
    expect(run.mock.calls[0][0]).toContain('value=blue-stack');
  });

  test('should report a rollback that failed', async () => {
    run.mockImplementation(() => {
      throw new Error('no access');
    });

    const result = await manager.rollbackToBlue('blue-stack');

    expect(result.success).toBe(false);
    expect(result.error).toBe('no access');
  });

  test('should update every function on green', async () => {
    expect(await manager.deployToGreen({ lambdaPackages: ['connect', 'audio'] })).toMatchObject({ success: true });
    expect(run.mock.calls.map(([command]) => command.match(/--function-name (\S+)/)[1])).toEqual(['connect', 'audio']);
  });

  test('should stop at the first function that cannot be updated', async () => {
    run.mockImplementation(() => {
      throw new Error('no access');
    });

    expect(await manager.deployToGreen({ lambdaPackages: ['connect', 'audio'] })).toMatchObject({ success: false, error: 'no access' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('should pass green only when its pages answer', async () => {
    const request = jest.spyOn(global, 'fetch').mockResolvedValue({ status: 200 } as Response);
    expect(await manager.runSmokeTests('https://green.example.com')).toMatchObject({ passed: 3, failed: 0 });

    jest.spyOn(SmokeTestRunner.prototype, 'validateCriticalPaths').mockResolvedValueOnce(false);
    expect(await manager.runSmokeTests('https://green.example.com')).toMatchObject({ passed: 0, failed: 3 });

    jest.spyOn(SmokeTestRunner.prototype, 'validateCriticalPaths').mockRejectedValueOnce(new Error('no route'));
    expect((await manager.runSmokeTests('https://green.example.com')).failures[0].errorMessage).toBe('no route');
    request.mockRestore();
  });

  test('should read the error rate, latency and requests after the waiting time', async () => {
    jest.useFakeTimers();
    run.mockReturnValueOnce('1.5\n').mockReturnValueOnce('820\n').mockReturnValueOnce('None\n');
    const reading = manager.monitorMetrics('green', 10);
    await jest.advanceTimersByTimeAsync(10 * 60 * 1000 - 1);
    expect(run).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(await reading).toMatchObject({ errorRate: 1.5, latencyP99: 820, requestCount: 0 });
    jest.useRealTimers();
  });

  test('should keep blue for a day before removing it', async () => {
    jest.useFakeTimers();
    const removing = manager.decommissionBlue('blue-stack');
    await jest.advanceTimersByTimeAsync(24 * 60 * 60 * 1000 - 1);
    expect(run).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await removing;
    expect(run.mock.calls[0][0]).toContain('cdk destroy blue-stack');
    jest.useRealTimers();
  });
});
