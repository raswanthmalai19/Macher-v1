/**
 * Property-Based Tests for Migration Manager
 * 
 * Requirements: 14.2, 14.3
 */

import * as fc from 'fast-check';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MigrationManager } from '../../../pipeline/deploy/MigrationManager';

// Nothing in this file may run a real command
jest.mock('child_process', () => ({ execSync: jest.fn() }));

jest.mock('../../../pipeline/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const run = execSync as unknown as jest.Mock;

describe('Migration Manager Property Tests', () => {
  /**
   * Property 61: Migration execution ordering
   * Validates: Requirements 14.2
   */
  test('Property 61: pending migrations should be the newer ones, in version order', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.integer({ min: 1, max: 100 }), { minLength: 1, maxLength: 10 }),
        fc.integer({ min: 0, max: 100 }),
        async (versions, currentVersion) => {
          const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'macher-migrations-'));
          try {
            for (const version of versions) {
              fs.writeFileSync(path.join(folder, `${version}.json`), JSON.stringify({ version }));
            }

            const pending = await new MigrationManager(folder).detectPendingMigrations(currentVersion);

            expect(pending.map((m) => m.version)).toEqual(
              versions.filter((v) => v > currentVersion).sort((a, b) => a - b)
            );
          } finally {
            fs.rmSync(folder, { recursive: true });
          }
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Property 62: Migration failure safety
   * Validates: Requirements 14.3
   */
  test('Property 62: a failed migration should be reported with its reason, never as a success', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1 }), async (reason) => {
        run.mockImplementation(() => {
          throw new Error(reason);
        });

        const result = await new MigrationManager('unused').executeMigration({
          id: 'm1',
          version: 1,
          description: '',
          upScript: 'up',
          downScript: 'down',
          checksum: '',
        });

        expect(result.success).toBe(false);
        expect(result.error).toBe(reason);
      }),
      { numRuns: 100 }
    );
  });
});
