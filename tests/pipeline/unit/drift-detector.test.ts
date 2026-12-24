/**
 * Unit Tests for DriftDetector
 * Requirements: 12.1, 12.2, 12.4, 12.6
 */

import {
  CloudFormationClient,
  DescribeStackDriftDetectionStatusCommand,
  DescribeStackResourceDriftsCommand,
  DetectStackDriftCommand,
} from '@aws-sdk/client-cloudformation';
import { mockClient } from 'aws-sdk-client-mock';
import { DriftDetector } from '../../../pipeline/deploy/DriftDetector';
import type { DriftResult } from '../../../pipeline/types';

jest.mock('../../../pipeline/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const cloudFormation = mockClient(CloudFormationClient);

describe('DriftDetector Unit Tests', () => {
  let detector: DriftDetector;

  beforeEach(() => {
    cloudFormation.reset();
    cloudFormation.on(DetectStackDriftCommand).resolves({ StackDriftDetectionId: 'detection-1' });
    detector = new DriftDetector('us-east-1');
    // The detector waits five seconds between checks
    jest.spyOn(detector as any, 'sleep').mockResolvedValue(undefined);
  });

  function detectionEnds(status: 'DETECTION_COMPLETE' | 'DETECTION_FAILED', drift: 'IN_SYNC' | 'DRIFTED') {
    cloudFormation.on(DescribeStackDriftDetectionStatusCommand).resolves({
      StackId: 'stack-1',
      StackDriftDetectionId: 'detection-1',
      DetectionStatus: status,
      StackDriftStatus: drift,
      Timestamp: new Date(),
    });
  }

  test('should detect stack drift', async () => {
    detectionEnds('DETECTION_COMPLETE', 'DRIFTED');
    cloudFormation.on(DescribeStackResourceDriftsCommand).resolves({
      StackResourceDrifts: [
        {
          StackId: 'stack-1',
          LogicalResourceId: 'SessionsTable',
          PhysicalResourceId: 'sessions',
          ResourceType: 'AWS::DynamoDB::Table',
          StackResourceDriftStatus: 'MODIFIED',
          PropertyDifferences: [
            { PropertyPath: '/BillingMode', ExpectedValue: 'A', ActualValue: 'B', DifferenceType: 'NOT_EQUAL' },
          ],
          Timestamp: new Date(),
        },
      ],
    });

    const result = await detector.detectStackDrift('my-stack');

    expect(result.driftStatus).toBe('DRIFTED');
    expect(result.driftedResources).toHaveLength(1);
    expect(result.driftedResources[0]).toMatchObject({
      logicalResourceId: 'SessionsTable',
      driftType: 'MODIFIED',
    });
    expect(detector.getDriftHistory()).toHaveLength(1);
  });

  test('should report a stack with no drift as in sync', async () => {
    detectionEnds('DETECTION_COMPLETE', 'IN_SYNC');
    cloudFormation.on(DescribeStackResourceDriftsCommand).resolves({ StackResourceDrifts: [] });

    const result = await detector.detectStackDrift('my-stack');

    expect(result.driftStatus).toBe('IN_SYNC');
    expect(result.driftedResources).toEqual([]);
  });

  test('should fail when AWS could not finish the check', async () => {
    detectionEnds('DETECTION_FAILED', 'IN_SYNC');

    await expect(detector.detectStackDrift('my-stack')).rejects.toThrow('DETECTION_FAILED');
    expect(detector.getDriftHistory()).toEqual([]);
  });

  test('should generate drift report', () => {
    const result: DriftResult = {
      stackName: 'my-stack',
      driftStatus: 'DRIFTED',
      detectionTime: new Date(),
      driftedResources: [
        {
          logicalResourceId: 'SessionsTable',
          physicalResourceId: 'sessions',
          resourceType: 'AWS::DynamoDB::Table',
          driftType: 'MODIFIED',
          propertyDifferences: [],
        },
      ],
    };

    const report = detector.generateDriftReport([
      result,
      { ...result, stackName: 'other-stack', driftStatus: 'IN_SYNC', driftedResources: [] },
    ]);

    expect(report).toContain('Stacks Analyzed: 2');
    expect(report).toContain('### my-stack');
    expect(report).toContain('SessionsTable');
    expect(report).toContain('- other-stack');
  });
});
