/**
 * Unit Tests for RollbackManager
 * Requirements: 6.1, 6.2, 6.3, 6.4, 6.5
 */

import { execSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { RollbackManager } from '../../../pipeline/deploy/RollbackManager';

// Nothing in this file may run a real command
jest.mock('child_process', () => ({ execSync: jest.fn() }));

jest.mock('../../../pipeline/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const run = execSync as unknown as jest.Mock;

function deployment(version: string) {
  return { success: true, stackName: 'production', stackOutputs: { Version: version }, duration: 1 };
}

describe('RollbackManager Unit Tests', () => {
  let folder: string;
  let manager: RollbackManager;

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'macher-history-'));
    manager = new RollbackManager(folder);
    run.mockReset().mockImplementation((command: string) => {
      if (command.includes('describe-stack-resources')) return '["fraud-detection"]';
      if (command.includes('get-function')) return '7\n';
      return '{}';
    });
  });

  afterEach(() => {
    fs.rmSync(folder, { recursive: true });
  });

  test('should save deployment snapshot', async () => {
    await manager.saveDeploymentSnapshot(deployment('v1.0.0'));

    const [snapshot] = await manager.getDeploymentHistory('production');
    expect(snapshot.version).toBe('v1.0.0');
    expect(snapshot.timestamp).toBeInstanceOf(Date);
    expect(snapshot.lambdaVersions.get('fraud-detection')).toBe('7');
  });

  test('should rollback to previous version', async () => {
    await manager.saveDeploymentSnapshot(deployment('v0.9.0'));
    await manager.saveDeploymentSnapshot(deployment('v1.0.0'));
    run.mockClear();

    const result = await manager.rollbackToVersion('production', 'v0.9.0');

    expect(result).toMatchObject({ success: true, previousVersion: 'v0.9.0' });
    const commands = run.mock.calls.map((call) => call[0]).join('\n');
    expect(commands).toContain('rollback-stack --stack-name production');
    expect(commands).toContain('--function-version 7');
  });

  test('should not touch anything when the version is unknown', async () => {
    const result = await manager.rollbackToVersion('production', 'v9.9.9');

    expect(result.success).toBe(false);
    expect(result.error).toContain('v9.9.9 not found');
    expect(run).not.toHaveBeenCalled();
  });

  test('should maintain deployment history of 10 items', async () => {
    for (let i = 0; i < 15; i++) {
      await manager.saveDeploymentSnapshot(deployment(`v1.${i}.0`));
    }

    const history = await manager.getDeploymentHistory('production', 100);
    expect(history).toHaveLength(10);
    expect(history[0].version).toBe('v1.14.0');
    expect(history[9].version).toBe('v1.5.0');
  });
});
