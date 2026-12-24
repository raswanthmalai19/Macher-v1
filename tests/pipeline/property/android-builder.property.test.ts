/**
 * Property-Based Tests for Android Builder
 * 
 * These tests verify universal properties of the Android build system
 * using randomized test data to ensure correctness across all inputs.
 * 
 * Requirements: 5.2, 5.3, 5.6
 */

import * as fc from 'fast-check';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AndroidBuilder, SignedAPK } from '../../../pipeline/deploy/AndroidBuilder';

// Nothing in this file may run a real command
jest.mock('child_process', () => ({ execSync: jest.fn() }));

jest.mock('../../../pipeline/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const run = execSync as unknown as jest.Mock;
const word = fc.stringMatching(/^[A-Za-z0-9]{8,30}$/);

const signedApk: SignedAPK = {
  path: '/builds/app-signed.apk',
  variant: 'release',
  versionCode: 1,
  versionName: '1.0.0',
  size: 1,
  signed: true,
  keystore: 'release-key',
};

describe('Android Builder Property Tests', () => {
  let project: string;

  beforeEach(() => {
    run.mockReset().mockReturnValue('');
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'macher-android-'));
    fs.mkdirSync(path.join(project, 'app'));
  });

  afterEach(() => {
    fs.rmSync(project, { recursive: true });
  });

  /**
   * Feature: deployment-cicd-pipeline, Property 22: signing keys
   * Validates: Requirements 5.2, 5.3
   */
  describe('Property 22: Signing keys', () => {
    test('a release build should use exactly the keystore it was given', async () => {
      const output = path.join(project, 'app', 'build', 'outputs', 'apk', 'release');
      fs.mkdirSync(output, { recursive: true });
      fs.writeFileSync(path.join(output, 'app-release.apk'), 'apk');

      await fc.assert(
        fc.asyncProperty(word, word, word, async (password, alias, keyPassword) => {
          run.mockClear();
          const apk = await new AndroidBuilder(project).buildReleaseAPK([], {
            path: `/keys/${alias}.keystore`,
            password,
            alias,
            keyPassword,
          });

          const command = run.mock.calls[0][0];
          expect(apk.keystore).toBe(alias);
          expect(command).toContain(`store.file=/keys/${alias}.keystore`);
          expect(command).toContain(`store.password=${password}`);
          expect(command).toContain(`key.alias=${alias}`);
          expect(command).toContain(`key.password=${keyPassword}`);
        }),
        { numRuns: 100 }
      );
    });

    test('a keystore should come out of base64 byte for byte', async () => {
      await fc.assert(
        fc.asyncProperty(fc.uint8Array({ minLength: 1, maxLength: 500 }), async (bytes) => {
          const encoded = Buffer.from(bytes).toString('base64');
          const loaded = await new AndroidBuilder(project).loadKeystore(encoded, 'store', 'alias', 'key');

          expect(fs.readFileSync(loaded.path).equals(Buffer.from(bytes))).toBe(true);
        }),
        { numRuns: 100 }
      );
    });
  });

  /**
   * Feature: deployment-cicd-pipeline, Property 25: APK signature verification
   * Validates: Requirements 5.6
   */
  describe('Property 25: APK signature verification', () => {
    test('an APK should pass only when jarsigner verified it without signer errors', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom(
            { line: 'jar verified.', valid: true },
            { line: 'jar verified, with signer errors.', valid: false },
            { line: 'jar is unsigned.', valid: false },
            { line: 'no manifest.', valid: false }
          ),
          fc.array(word, { maxLength: 5 }),
          async ({ line, valid }, entries) => {
            run.mockReturnValue([...entries.map((e) => `sm 100 ${e}.class`), line].join('\n'));

            expect(await new AndroidBuilder(project).verifyAPKSignature(signedApk)).toBe(valid);
          }
        ),
        { numRuns: 100 }
      );
    });
  });
});
