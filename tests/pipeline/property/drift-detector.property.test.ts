/**
 * Property-Based Tests for Drift Detector
 * 
 * Requirements: 12.2
 */

import * as fc from 'fast-check';
import { DriftDetector } from '../../../pipeline/deploy/DriftDetector';
import type { DriftResult, DriftStatus } from '../../../pipeline/types';

jest.mock('../../../pipeline/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

describe('Drift Detector Property Tests', () => {
  test('drift report should count every stack under its own status', () => {
    const detector = new DriftDetector('us-east-1');

    fc.assert(
      fc.property(
        fc.array(fc.constantFrom<DriftStatus>('DRIFTED', 'IN_SYNC', 'UNKNOWN'), { maxLength: 20 }),
        (statuses) => {
          const results: DriftResult[] = statuses.map((driftStatus, i) => ({
            stackName: `stack-${i}-end`,
            driftStatus,
            driftedResources: [],
            detectionTime: new Date(),
          }));
          const count = (status: DriftStatus) => statuses.filter((s) => s === status).length;

          const report = detector.generateDriftReport(results);

          expect(report).toContain(`Stacks Analyzed: ${statuses.length}\n`);
          expect(report).toContain(`- Drifted: ${count('DRIFTED')}\n`);
          expect(report).toContain(`- In Sync: ${count('IN_SYNC')}\n`);
          expect(report).toContain(`- Unknown: ${count('UNKNOWN')}\n`);
          for (const result of results.filter((r) => r.driftStatus !== 'UNKNOWN')) {
            expect(report).toContain(result.stackName);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
