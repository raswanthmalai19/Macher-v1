/**
 * Unit Tests for BlueGreenManager
 * Requirements: 13.1, 13.2, 13.4, 13.6
 */

import { execSync } from 'child_process';
import { BlueGreenManager } from '../../../pipeline/deploy/BlueGreenManager';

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
});
