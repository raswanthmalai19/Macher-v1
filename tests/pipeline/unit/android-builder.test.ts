/**
 * Unit Tests for AndroidBuilder
 * 
 * These tests verify specific examples, edge cases, and error conditions
 * for the Android build system.
 * 
 * Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6
 */

import { execSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AndroidBuilder, Keystore, SignedAPK } from '../../../pipeline/deploy/AndroidBuilder';

// Nothing in this file may run a real command
jest.mock('child_process', () => ({ execSync: jest.fn() }));

jest.mock('../../../pipeline/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const keystore: Keystore = {
  path: '/keys/test.keystore',
  password: 'store-secret',
  alias: 'release-key',
  keyPassword: 'key-secret',
};

const run = execSync as unknown as jest.Mock;

const signedApk: SignedAPK = {
  path: '/builds/app-signed.apk',
  variant: 'release',
  versionCode: 1,
  versionName: '1.0.0',
  size: 1,
  signed: true,
  keystore: 'release-key',
};

describe('AndroidBuilder Unit Tests', () => {
  let project: string;
  let androidBuilder: AndroidBuilder;

  /** Stands in for Gradle: writes the APK that a real build would leave behind */
  function gradleBuilds(variant: 'debug' | 'release') {
    run.mockImplementation(() => {
      const folder = path.join(project, 'app', 'build', 'outputs', 'apk', variant);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, `app-${variant}.apk`), 'apk bytes');
      return 'BUILD SUCCESSFUL';
    });
  }

  function commandFails(message: string) {
    run.mockImplementation(() => {
      throw new Error(message);
    });
  }

  beforeEach(() => {
    run.mockReset().mockReturnValue('');
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'macher-android-'));
    fs.mkdirSync(path.join(project, 'app'));
    fs.writeFileSync(path.join(project, 'app', 'build.gradle'), 'versionCode 42\nversionName "2.1.0"\n');
    androidBuilder = new AndroidBuilder(project);
  });

  afterEach(() => {
    fs.rmSync(project, { recursive: true });
  });

  describe('setupEnvironment', () => {
    test('should check for Java and Gradle', async () => {
      await androidBuilder.setupEnvironment();

      expect(run.mock.calls.map((call) => call[0])).toEqual(['java -version', 'gradle --version']);
    });

    test('should name the tool that is missing', async () => {
      commandFails('not found');

      await expect(androidBuilder.setupEnvironment()).rejects.toThrow('Java is not installed');
    });

    test('should fail when the Android project is missing', async () => {
      await expect(new AndroidBuilder(path.join(project, 'missing')).setupEnvironment()).rejects.toThrow(
        'Android project not found'
      );
    });
  });

  describe('loadKeystore', () => {
    test('should load keystore from base64 encoded string', async () => {
      const encoded = Buffer.from('mock-keystore-data').toString('base64');

      const loaded = await androidBuilder.loadKeystore(encoded, 'store', 'alias', 'key');

      expect(loaded).toMatchObject({ password: 'store', alias: 'alias', keyPassword: 'key' });
      expect(fs.readFileSync(loaded.path, 'utf-8')).toBe('mock-keystore-data');
    });

    test.each(['not-valid-base64!!!', '', '  \n'])('should refuse the keystore text %j', async (encoded) => {
      await expect(androidBuilder.loadKeystore(encoded, 'store', 'alias', 'key')).rejects.toThrow(/base64/);
      expect(fs.existsSync(path.join(project, 'app', 'keystore.jks'))).toBe(false);
    });
  });

  describe('buildDebugAPK', () => {
    test('should build debug APK successfully', async () => {
      gradleBuilds('debug');

      const apk = await androidBuilder.buildDebugAPK(['--stacktrace']);

      expect(apk).toMatchObject({ variant: 'debug', versionCode: 42, versionName: '2.1.0', size: 9 });
      expect(run.mock.calls[0][0]).toContain('gradlew assembleDebug --stacktrace');
    });

    test('should handle Gradle build failures', async () => {
      commandFails('BUILD FAILED');

      await expect(androidBuilder.buildDebugAPK()).rejects.toThrow('BUILD FAILED');
    });

    test('should fail when the build leaves no APK', async () => {
      await expect(androidBuilder.buildDebugAPK()).rejects.toThrow('Debug APK not found');
    });
  });

  describe('buildReleaseAPK', () => {
    test('should build release APK with signing', async () => {
      gradleBuilds('release');

      const apk = await androidBuilder.buildReleaseAPK([], keystore);

      expect(apk).toMatchObject({ variant: 'release', signed: true, keystore: 'release-key' });
      expect(run.mock.calls[0][0]).toContain('assembleRelease');
      expect(run.mock.calls[0][0]).toContain('store.file=/keys/test.keystore');
    });

    test('should fail when the build leaves no APK', async () => {
      await expect(androidBuilder.buildReleaseAPK([], keystore)).rejects.toThrow('Release APK not found');
    });
  });

  describe('signAPK', () => {
    const apk = { path: '/builds/app.apk', variant: 'release' as const, versionCode: 1, versionName: '1', size: 1 };

    test('should sign APK with provided keystore', async () => {
      const signed = await androidBuilder.signAPK(apk, keystore);

      expect(signed).toMatchObject({ path: '/builds/app-signed.apk', signed: true, keystore: 'release-key' });
      expect(run.mock.calls[0][0]).toContain('jarsigner');
    });

    test('should throw error if signing fails', async () => {
      commandFails('jarsigner: unable to sign jar');

      await expect(androidBuilder.signAPK(apk, keystore)).rejects.toThrow('unable to sign');
    });
  });

  describe('verifyAPKSignature', () => {
    test.each([
      ['valid', 'jar verified.', true],
      ['unsigned', 'jar is unsigned.', false],
      ['signed by someone who cannot be trusted', 'jar verified, with signer errors.', false],
    ])('should judge an APK that is %s', async (_name, output, expected) => {
      run.mockReturnValue(output);

      expect(await androidBuilder.verifyAPKSignature(signedApk)).toBe(expected);
    });

    test('should not accept an APK that could not be checked', async () => {
      commandFails('SHA-256 digest error');

      expect(await androidBuilder.verifyAPKSignature(signedApk)).toBe(false);
    });
  });

  describe('uploadArtifact', () => {
    test('should upload APK to artifact storage', async () => {
      const result = await androidBuilder.uploadArtifact(signedApk, 's3://bucket/macher.apk');

      expect(result).toMatchObject({ success: true, url: 'https://s3.amazonaws.com/bucket/macher.apk' });
      expect(run.mock.calls[0][0]).toContain('aws s3 cp /builds/app-signed.apk s3://bucket/macher.apk');
    });

    test('should copy the APK to a local folder', async () => {
      const source = path.join(project, 'app.apk');
      const target = path.join(project, 'out', 'macher.apk');
      fs.writeFileSync(source, 'apk bytes');

      const result = await androidBuilder.uploadArtifact({ ...signedApk, path: source }, target);

      expect(result.success).toBe(true);
      expect(fs.readFileSync(target, 'utf-8')).toBe('apk bytes');
      expect(run).not.toHaveBeenCalled();
    });

    test('should handle upload failures', async () => {
      commandFails('Network error');

      expect(await androidBuilder.uploadArtifact(signedApk, 's3://bucket/macher.apk')).toMatchObject({
        success: false,
        error: 'Network error',
      });
    });
  });
});
