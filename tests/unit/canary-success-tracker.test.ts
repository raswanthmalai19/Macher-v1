import { CloudWatchClient, GetMetricStatisticsCommand } from '@aws-sdk/client-cloudwatch';
import { mockClient } from 'aws-sdk-client-mock';
import { CanarySuccessTracker } from '../../lib/monitoring/canary-success-tracker';

const cloudwatch = mockClient(CloudWatchClient);
const publisher = { publishMetric: jest.fn(async () => undefined), flush: jest.fn(async () => undefined) };
const tracker = new CanarySuccessTracker({ metricPublisher: publisher as any });
const START = new Date('2026-01-01T00:00:00Z');
const at = (minutes: number) => new Date(START.getTime() + minutes * 60000);
const check = (minutes: number, success: boolean) => ({ canaryName: 'c', timestamp: at(minutes), success, duration: 10 });
const published = () => Object.fromEntries((publisher.publishMetric.mock.calls as any[]).map(([, name, value]) => [name, value]));

beforeEach(() => {
  jest.clearAllMocks();
  cloudwatch.reset();
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

test('no checks give no rate', () => {
  expect(tracker.calculateSuccessRate('c', [])).toMatchObject({ totalExecutions: 0, successRate: 0, availabilityPercentage: 0 });
});

test('time down is counted from a failure to the next check, whatever the order', () => {
  const rate = tracker.calculateSuccessRate('c', [check(10, true), check(0, true), check(5, false), check(20, true)]);
  expect(rate).toMatchObject({ successCount: 3, failureCount: 1, successRate: 75, availabilityPercentage: 75 });
  expect(rate.period).toEqual({ startTime: at(0), endTime: at(20) });
});

test('a single failed check means not available', () => {
  expect(tracker.calculateSuccessRate('c', [check(0, false)]).availabilityPercentage).toBe(0);
});

test('CloudWatch numbers are averaged', async () => {
  cloudwatch.on(GetMetricStatisticsCommand).resolves({ Datapoints: [{ Average: 100 }, { Average: 100 }, { Average: 100 }, {}] });
  expect(await tracker.fetchAndCalculateSuccessRate('c', at(0), at(20))).toMatchObject({
    successRate: 75, successCount: 3, failureCount: 1, totalExecutions: 4,
  });
  cloudwatch.on(GetMetricStatisticsCommand).resolves({});
  expect(await tracker.fetchAndCalculateSuccessRate('c', at(0), at(20))).toMatchObject({ successRate: 0, totalExecutions: 0 });
});

test('the rate is published with its counts', async () => {
  await tracker.publishSuccessRateMetrics(tracker.calculateSuccessRate('c', [check(0, true), check(5, false)]));
  expect(published()).toEqual({ SuccessRate: 50, Availability: 100, TotalExecutions: 2, FailureCount: 1 });
  expect(publisher.flush).toHaveBeenCalledWith('MACHER/Canaries');
});

test('each check is published as it happens', async () => {
  await tracker.trackExecution(check(0, true));
  expect(published()).toEqual({ ExecutionResult: 1, ExecutionDuration: 10 });
  await tracker.trackExecution({ ...check(5, false), errorMessage: 'timed out' });
  expect(published()).toEqual({ ExecutionResult: 0, ExecutionDuration: 10 });
});
