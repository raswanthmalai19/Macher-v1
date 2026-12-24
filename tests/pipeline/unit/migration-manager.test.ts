/**
 * Unit Tests for MigrationManager
 * Requirements: 14.1, 14.2, 14.3, 14.4, 14.5
 */

import { execSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Migration, MigrationManager } from '../../../pipeline/deploy/MigrationManager';

// Nothing in this file may run a real command
jest.mock('child_process', () => ({ execSync: jest.fn() }));

jest.mock('../../../pipeline/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const run = execSync as unknown as jest.Mock;

function migration(version: number): Migration {
  const upScript = `echo up ${version}`;
  const downScript = `echo down ${version}`;
  return {
    id: `migration-${version}`,
    version,
    description: `Migration ${version}`,
    upScript,
    downScript,
    checksum: createHash('sha256').update(upScript + downScript).digest('hex'),
  };
}

describe('MigrationManager Unit Tests', () => {
  let folder: string;
  let manager: MigrationManager;

  beforeEach(() => {
    run.mockReset();
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'macher-migrations-'));
    manager = new MigrationManager(folder);
  });

  afterEach(() => {
    fs.rmSync(folder, { recursive: true });
  });

  test('should list only newer migrations, in version order', async () => {
    for (const version of [3, 1, 2, 10]) {
      fs.writeFileSync(path.join(folder, `m${version}.json`), JSON.stringify(migration(version)));
    }

    const pending = await manager.detectPendingMigrations(1);

    expect(pending.map((m) => m.version)).toEqual([2, 3, 10]);
  });

  test('should find nothing pending when there is no migrations folder', async () => {
    const missing = new MigrationManager(path.join(folder, 'missing'));

    expect(await missing.detectPendingMigrations(0)).toEqual([]);
  });

  test('should create backup before production migration', async () => {
    run.mockReturnValue(JSON.stringify({ BackupDetails: { BackupArn: 'arn:backup' } }));

    const backup = await manager.createBackup('sessions');

    expect(backup).toMatchObject({ tableName: 'sessions', location: 'arn:backup' });
    expect(backup.backupId).toContain('sessions-backup-');
    expect(run.mock.calls[0][0]).toContain('create-backup');
  });

  test('should refuse a migration that was changed after it was written', async () => {
    const good = migration(1);

    expect(await manager.validateMigrationScripts([good])).toEqual({ valid: true, errors: [] });

    const result = await manager.validateMigrationScripts([{ ...good, upScript: 'echo something else' }]);
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual(['Migration migration-1: Checksum mismatch']);
  });

  test('should run the up script, and the down script on rollback', async () => {
    expect((await manager.executeMigration(migration(1))).success).toBe(true);
    expect((await manager.rollbackMigration(migration(1))).success).toBe(true);

    expect(run.mock.calls.map((call) => call[0])).toEqual(['echo up 1', 'echo down 1']);
  });

  test('should report a migration that failed', async () => {
    run.mockImplementation(() => {
      throw new Error('table is locked');
    });

    expect(await manager.executeMigration(migration(1))).toMatchObject({
      success: false,
      migrationId: 'migration-1',
      error: 'table is locked',
    });
  });

  test('should read the newest version from the history, and 0 when there is none', async () => {
    run.mockReturnValueOnce(JSON.stringify({ Items: [{ version: { N: '2' } }, { version: { N: '10' } }] }));
    expect(await manager.getCurrentVersion()).toBe(10);
    run.mockReturnValueOnce(JSON.stringify({ Items: [] }));
    expect(await manager.getCurrentVersion()).toBe(0);
  });

  test('should write each run to the history, with the reason when it failed', async () => {
    const failed = { success: false, migrationId: 'migration-1', duration: 3, error: 'table is locked' };
    await manager.updateMigrationHistory(migration(1), failed);
    const item = JSON.parse(run.mock.calls[0][0].match(/--item '(.*)'/)[1]);
    expect(item).toMatchObject({ migrationId: { S: 'migration-1' }, success: { BOOL: false }, error: { S: 'table is locked' } });
  });

  test('should fail loudly when a backup or the history cannot be written', async () => {
    run.mockImplementation(() => {
      throw new Error('no access');
    });
    await expect(manager.createBackup('sessions')).rejects.toThrow('no access');
    await expect(manager.updateMigrationHistory(migration(1), { success: true, migrationId: 'm', duration: 1 })).rejects.toThrow('no access');
    expect((await manager.rollbackMigration(migration(1))).success).toBe(false);
  });

  test('should name every empty script', async () => {
    const result = await manager.validateMigrationScripts([{ ...migration(1), upScript: ' ', downScript: '' }]);
    expect(result.errors).toEqual(expect.arrayContaining([
      'Migration migration-1: Up script is empty', 'Migration migration-1: Down script is empty',
    ]));
  });
});
