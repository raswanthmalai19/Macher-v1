/**
 * Property-Based Tests for Rollback Manager
 * 
 * Requirements: 6.1, 6.4
 */

import * as fc from 'fast-check';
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

describe('Rollback Manager Property Tests', () => {
  /**
   * Property 28: Deployment history retention
   * Validates: Requirements 6.4
   */
  test('Property 28: history should hold the newest deployments, newest first, up to its limit', async () => {
    (execSync as unknown as jest.Mock).mockReturnValue('[]');

    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.stringMatching(/^v[0-9]{1,3}$/), { minLength: 1, maxLength: 20 }),
        fc.integer({ min: 1, max: 10 }),
        async (versions, limit) => {
          const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'macher-history-'));
          try {
            const manager = new RollbackManager(folder, limit);
            for (const version of versions) {
              await manager.saveDeploymentSnapshot({
                success: true,
                stackName: 'production',
                stackOutputs: { Version: version },
                duration: 1,
              });
            }

            const history = await manager.getDeploymentHistory('production', 100);

            expect(history.map((entry) => entry.version)).toEqual([...versions].reverse().slice(0, limit));
          } finally {
            fs.rmSync(folder, { recursive: true });
          }
        }
      ),
      { numRuns: 50 }
    );
  });
});
