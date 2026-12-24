/**
 * Unit Tests for TestExecutor
 * 
 * These tests verify specific examples, edge cases, and error conditions
 * for the test execution framework.
 * 
 * Requirements: 3.1, 3.2, 3.3, 3.4, 3.5
 */

import { execSync } from 'child_process';
import { TestExecutor } from '../../../pipeline/test/TestExecutor';
import type { TestResult } from '../../../pipeline/types';

// Nothing in this file may run a real command
jest.mock('child_process', () => ({ execSync: jest.fn() }));

jest.mock('../../../pipeline/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const run = execSync as unknown as jest.Mock;

function jestOutput(passed: number, failures: string[] = []): string {
  return JSON.stringify({
    numTotalTests: passed + failures.length,
    numPassedTests: passed,
    numFailedTests: failures.length,
    testResults: [
      {
        assertionResults: failures.map((message, i) => ({
          status: 'failed',
          fullName: `failing test ${i + 1}`,
          failureMessages: [message],
        })),
      },
    ],
  });
}

/** Jest ends with an error when a test fails, and still prints its results */
function failWith(stdout: string): void {
  run.mockImplementation(() => {
    throw Object.assign(new Error('Command failed'), { stdout });
  });
}

function resultWithCoverage(lines: number): TestResult {
  return {
    testSuite: 'unit',
    totalTests: 1,
    passed: 1,
    failed: 0,
    skipped: 0,
    duration: 1,
    coverage: { lines, branches: 60, functions: 70, statements: 80 },
    failures: [],
  };
}

describe('TestExecutor Unit Tests', () => {
  let testExecutor: TestExecutor;

  beforeEach(() => {
    run.mockReset();
    testExecutor = new TestExecutor();
  });

  describe('runUnitTests', () => {
    test('should execute Jest unit tests successfully', async () => {
      run.mockReturnValue(jestOutput(50));

      const result = await testExecutor.runUnitTests();

      expect(result).toMatchObject({ testSuite: 'unit', totalTests: 50, passed: 50, failed: 0, failures: [] });
    });

    test('should read results printed after the lines npm adds', async () => {
      run.mockReturnValue(`\n> macher@1.0.0 test\n> jest --json\n\n${jestOutput(3)}`);

      expect((await testExecutor.runUnitTests()).passed).toBe(3);
    });

    test('should handle test failures correctly', async () => {
      failWith(jestOutput(48, ['Expected true to be false', 'Timed out']));

      const result = await testExecutor.runUnitTests();

      expect(result).toMatchObject({ totalTests: 50, passed: 48, failed: 2 });
      expect(result.failures[0]).toMatchObject({
        testName: 'failing test 1',
        errorMessage: 'Expected true to be false',
      });
    });

    test('should handle Jest execution errors', async () => {
      run.mockImplementation(() => {
        throw new Error('Jest command not found');
      });

      await expect(testExecutor.runUnitTests()).rejects.toThrow('Jest command not found');
    });
  });

  describe('runPropertyTests', () => {
    test('should execute fast-check property tests with correct iteration count', async () => {
      run.mockReturnValue(jestOutput(20));

      const result = await testExecutor.runPropertyTests(undefined, 250);

      expect(result).toMatchObject({ testSuite: 'property', totalTests: 20 });
      expect(run.mock.calls[0][0]).toContain('FAST_CHECK_NUM_RUNS=250');
      expect(run.mock.calls[0][0]).toContain('property');
    });

    test('should report property test failures with counterexamples', async () => {
      failWith(jestOutput(19, ['Property failed after 42 tests\nCounterexample: {"value": -1}']));

      const result = await testExecutor.runPropertyTests();

      expect(result.failed).toBe(1);
      expect(result.failures[0].errorMessage).toContain('Counterexample');
    });
  });

  describe('runIntegrationTests', () => {
    test('should execute integration tests against the named environment', async () => {
      run.mockReturnValue(jestOutput(10));

      const result = await testExecutor.runIntegrationTests('staging');

      expect(result).toMatchObject({ testSuite: 'integration', passed: 10 });
      expect(run.mock.calls[0][0]).toContain('TEST_ENV=staging');
      expect(run.mock.calls[0][0]).toContain('tests/integration');
    });

    test('should handle LocalStack connection failures', async () => {
      failWith(jestOutput(0, ['Could not connect to LocalStack']));

      const result = await testExecutor.runIntegrationTests();

      expect(result.passed).toBe(0);
      expect(result.failures[0].errorMessage).toContain('LocalStack');
    });
  });

  describe('runSmokeTests', () => {
    test('should execute smoke tests against the given endpoint', async () => {
      run.mockReturnValue(jestOutput(2));

      const result = await testExecutor.runSmokeTests('https://api.example.com');

      expect(result).toMatchObject({ testSuite: 'smoke', passed: 2, failed: 0 });
      expect(run.mock.calls[0][0]).toContain('SMOKE_TEST_ENDPOINT=https://api.example.com');
    });

    test('should fail if any smoke test fails', async () => {
      failWith(jestOutput(1, ['Lambda did not answer']));

      expect((await testExecutor.runSmokeTests('https://api.example.com')).failed).toBe(1);
    });
  });

  describe('generateCoverageReport', () => {
    test('should average coverage over all results', () => {
      const report = testExecutor.generateCoverageReport([resultWithCoverage(90), resultWithCoverage(80)]);

      expect(report.coverage).toEqual({ lines: 85, branches: 60, functions: 70, statements: 80 });
    });

    test('should enforce coverage thresholds', () => {
      expect(new TestExecutor('.', 70).generateCoverageReport([resultWithCoverage(65)])).toMatchObject({
        threshold: 70,
        meetsThreshold: false,
      });
      expect(new TestExecutor('.', 70).generateCoverageReport([resultWithCoverage(70)]).meetsThreshold).toBe(true);
    });

    test('should not pass when there are no results', () => {
      expect(testExecutor.generateCoverageReport([]).meetsThreshold).toBe(false);
    });
  });

  describe('error handling', () => {
    test.each(['invalid json', ''])('should not turn unreadable output %j into a clean result', async (output) => {
      run.mockReturnValue(output);

      await expect(testExecutor.runUnitTests()).rejects.toThrow('Could not read the unit test results');
    });

    test('should pass on the reason when a run breaks before any test starts', async () => {
      run.mockImplementation(() => {
        throw Object.assign(new Error('Module not found: fast-check'), { stdout: '' });
      });

      await expect(testExecutor.runPropertyTests()).rejects.toThrow('fast-check');
    });
  });
});
