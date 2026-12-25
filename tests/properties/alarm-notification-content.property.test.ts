import * as fc from 'fast-check';
import { SNSNotificationHandler } from '../../lib/monitoring/sns-notification-handler';
import { NotificationMessage, AlarmSeverity } from '../../lib/monitoring/types';

/**
 * Property-Based Tests for Alarm Notification Content
 * 
 * These tests validate:
 * - Alarm Notification Content
 */

// Mock the logger to suppress console output during tests
jest.mock('../../lib/monitoring/structured-logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    log: jest.fn(),
  },
  StructuredLogger: jest.fn().mockImplementation(() => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    log: jest.fn(),
  })),
}));

// Mock AWS SDK SNS client
jest.mock('@aws-sdk/client-sns', () => ({
  SNSClient: jest.fn().mockImplementation(() => ({
    send: jest.fn().mockResolvedValue({}),
  })),
  PublishCommand: jest.fn(),
}));

describe('Alarm Notification Content Properties', () => {
  /**
   * Alarm Notification Content
   * 
   * For any alarm notification sent to SNS, the message
   * should contain severity level, alarm name, affected component, current
   * metric value, threshold, timestamp, dashboard link, and remediation steps.
   */
  test('Alarm notifications contain all required fields', () => {
    fc.assert(
      fc.property(
        fc.record({
          severity: fc.constantFrom<AlarmSeverity>('critical', 'warning', 'info'),
          alarmName: fc.string({ minLength: 5, maxLength: 100 }).filter(s => s.trim().length > 0),
          alarmDescription: fc.string({ minLength: 10, maxLength: 500 }).filter(s => s.trim().length > 0),
          metricName: fc.string({ minLength: 3, maxLength: 50 }).filter(s => s.trim().length > 0),
          currentValue: fc.double({ min: 0, max: 10000, noNaN: true }),
          threshold: fc.double({ min: 0, max: 10000, noNaN: true }),
          dashboardName: fc.string({ minLength: 3, maxLength: 50 }).filter(s => s.trim().length > 0),
          region: fc.constantFrom('us-east-1', 'us-west-2', 'eu-west-1'),
        }),
        (config) => {
          // Create notification message using the static factory method
          const message = SNSNotificationHandler.createNotificationFromAlarm(
            config.alarmName,
            config.alarmDescription,
            config.metricName,
            config.currentValue,
            config.threshold,
            config.severity,
            config.dashboardName,
            config.region
          );

          // Message must contain severity level
          expect(message).toHaveProperty('severity');
          expect(message.severity).toBe(config.severity);
          expect(['critical', 'warning', 'info']).toContain(message.severity);

          // Message must contain alarm name
          expect(message).toHaveProperty('alarmName');
          expect(message.alarmName).toBe(config.alarmName);
          expect(message.alarmName.length).toBeGreaterThan(0);

          // Message must contain alarm description (affected component context)
          expect(message).toHaveProperty('alarmDescription');
          expect(message.alarmDescription).toBe(config.alarmDescription);
          expect(message.alarmDescription.length).toBeGreaterThan(0);

          // Message must contain metric name
          expect(message).toHaveProperty('metricName');
          expect(message.metricName).toBe(config.metricName);
          expect(message.metricName.length).toBeGreaterThan(0);

          // Message must contain current metric value
          expect(message).toHaveProperty('currentValue');
          expect(message.currentValue).toBe(config.currentValue);
          expect(typeof message.currentValue).toBe('number');
          expect(Number.isFinite(message.currentValue)).toBe(true);

          // Message must contain threshold value
          expect(message).toHaveProperty('threshold');
          expect(message.threshold).toBe(config.threshold);
          expect(typeof message.threshold).toBe('number');
          expect(Number.isFinite(message.threshold)).toBe(true);

          // Message must contain timestamp
          expect(message).toHaveProperty('timestamp');
          expect(message.timestamp).toBeTruthy();
          // Validate ISO 8601 format
          const timestamp = new Date(message.timestamp);
          expect(timestamp.toISOString()).toBe(message.timestamp);
          expect(timestamp.getTime()).toBeLessThanOrEqual(Date.now());

          // Message must contain dashboard link
          expect(message).toHaveProperty('dashboardLink');
          expect(message.dashboardLink).toBeTruthy();
          expect(message.dashboardLink).toContain('https://');
          expect(message.dashboardLink).toContain('cloudwatch');
          expect(message.dashboardLink).toContain(config.region);
          expect(message.dashboardLink).toContain(config.dashboardName);

          // Message must contain remediation steps
          expect(message).toHaveProperty('remediationSteps');
          expect(Array.isArray(message.remediationSteps)).toBe(true);
          expect(message.remediationSteps.length).toBeGreaterThan(0);
          
          // All remediation steps should be non-empty strings
          message.remediationSteps.forEach(step => {
            expect(typeof step).toBe('string');
            expect(step.length).toBeGreaterThan(0);
          });
        }
      ),
      { numRuns: 20 }
    );
  });

  /**
   * Test notification message formatting
   */
  test('Formatted notification messages contain all required information', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          severity: fc.constantFrom<AlarmSeverity>('critical', 'warning', 'info'),
          alarmName: fc.string({ minLength: 5, maxLength: 100 }).filter(s => s.trim().length > 0),
          alarmDescription: fc.string({ minLength: 10, maxLength: 500 }).filter(s => s.trim().length > 0),
          metricName: fc.string({ minLength: 3, maxLength: 50 }).filter(s => s.trim().length > 0),
          currentValue: fc.double({ min: 0, max: 10000, noNaN: true }),
          threshold: fc.double({ min: 0, max: 10000, noNaN: true }),
          dashboardName: fc.string({ minLength: 3, maxLength: 50 }).filter(s => s.trim().length > 0),
          region: fc.constantFrom('us-east-1', 'us-west-2', 'eu-west-1'),
          topicArn: fc.constant('arn:aws:sns:us-east-1:123456789012:MACHER-Alerts'),
        }),
        async (config) => {
          const handler = new SNSNotificationHandler({ region: config.region });
          
          const message = SNSNotificationHandler.createNotificationFromAlarm(
            config.alarmName,
            config.alarmDescription,
            config.metricName,
            config.currentValue,
            config.threshold,
            config.severity,
            config.dashboardName,
            config.region
          );

          // Send notification (mocked)
          await handler.sendNotification(
            config.topicArn,
            `MACHER Alert: ${config.alarmName}`,
            message
          );

          // Property: All required fields should be present in the message object
          expect(message.severity).toBeDefined();
          expect(message.alarmName).toBeDefined();
          expect(message.alarmDescription).toBeDefined();
          expect(message.metricName).toBeDefined();
          expect(message.currentValue).toBeDefined();
          expect(message.threshold).toBeDefined();
          expect(message.timestamp).toBeDefined();
          expect(message.dashboardLink).toBeDefined();
          expect(message.remediationSteps).toBeDefined();

          // Property: No required field should be null or undefined
          expect(message.severity).not.toBeNull();
          expect(message.alarmName).not.toBeNull();
          expect(message.alarmDescription).not.toBeNull();
          expect(message.metricName).not.toBeNull();
          expect(message.currentValue).not.toBeNull();
          expect(message.threshold).not.toBeNull();
          expect(message.timestamp).not.toBeNull();
          expect(message.dashboardLink).not.toBeNull();
          expect(message.remediationSteps).not.toBeNull();
        }
      ),
      { numRuns: 20 }
    );
  });

  /**
   * Test remediation steps are context-specific
   */
  test('Remediation steps are tailored to alarm type', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          { alarmName: 'MACHER-Lambda-Errors-High', expectedKeywords: ['lambda', 'function'] },
          { alarmName: 'MACHER-APIGateway-5xx-Errors', expectedKeywords: ['api', 'gateway'] },
          { alarmName: 'MACHER-DynamoDB-Throttle-Events', expectedKeywords: ['dynamodb', 'table'] },
          { alarmName: 'MACHER-HighLatency-P99', expectedKeywords: ['latency', 'slow', 'performance'] },
          { alarmName: 'MACHER-FreeTier-Usage-Warning', expectedKeywords: ['free tier', 'usage', 'tier'] },
          { alarmName: 'MACHER-Security-BruteForce-Detected', expectedKeywords: ['security', 'authentication', 'auth'] },
        ),
        (config) => {
          const remediationSteps = SNSNotificationHandler.getRemediationSteps(config.alarmName);

          // Remediation steps should be an array
          expect(Array.isArray(remediationSteps)).toBe(true);

          // Should have at least one remediation step
          expect(remediationSteps.length).toBeGreaterThan(0);

          // All steps should be non-empty strings
          remediationSteps.forEach(step => {
            expect(typeof step).toBe('string');
            expect(step.length).toBeGreaterThan(0);
            expect(step.trim().length).toBeGreaterThan(0);
          });

          // Steps should be context-specific (contain at least one relevant keyword)
          const allStepsText = remediationSteps.join(' ').toLowerCase();
          const hasRelevantKeyword = config.expectedKeywords.some(keyword => 
            allStepsText.includes(keyword.toLowerCase())
          );
          expect(hasRelevantKeyword).toBe(true);

          // Each step should be actionable (contain verbs)
          const actionVerbs = ['check', 'review', 'verify', 'consider', 'monitor', 'identify', 'alert', 'optimize', 'implement'];
          remediationSteps.forEach(step => {
            const stepLower = step.toLowerCase();
            const hasActionVerb = actionVerbs.some(verb => stepLower.includes(verb));
            expect(hasActionVerb).toBe(true);
          });
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Test dashboard link format
   */
  test('Dashboard links are properly formatted and accessible', () => {
    fc.assert(
      fc.property(
        fc.record({
          dashboardName: fc.string({ minLength: 3, maxLength: 50 })
            .filter(s => s.trim().length > 0 && !s.includes(' ')), // Filter out names with spaces
          region: fc.constantFrom('us-east-1', 'us-west-2', 'eu-west-1', 'ap-southeast-1'),
        }),
        (config) => {
          const message = SNSNotificationHandler.createNotificationFromAlarm(
            'Test-Alarm',
            'Test alarm description',
            'TestMetric',
            100,
            50,
            'warning',
            config.dashboardName,
            config.region
          );

          // Dashboard link should be a valid HTTPS URL
          expect(message.dashboardLink).toMatch(/^https:\/\//);

          // Link should point to CloudWatch console
          expect(message.dashboardLink).toContain('console.aws.amazon.com/cloudwatch');

          // Link should include the correct region
          expect(message.dashboardLink).toContain(`region=${config.region}`);

          // Link should include the dashboard name
          expect(message.dashboardLink).toContain(config.dashboardName);

          // Link should point to dashboards section
          expect(message.dashboardLink).toContain('dashboards');

          // Link format should follow CloudWatch URL pattern
          expect(message.dashboardLink).toMatch(/https:\/\/console\.aws\.amazon\.com\/cloudwatch\/home\?region=[\w-]+#dashboards:/);
        }
      ),
      { numRuns: 20 }
    );
  });

  /**
   * Test severity levels are valid
   */
  test('Notification severity levels are valid and consistent', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<AlarmSeverity>('critical', 'warning', 'info'),
        (severity) => {
          const message = SNSNotificationHandler.createNotificationFromAlarm(
            'Test-Alarm',
            'Test alarm description',
            'TestMetric',
            100,
            50,
            severity,
            'TestDashboard',
            'us-east-1'
          );

          // Severity should be one of the valid values
          expect(['critical', 'warning', 'info']).toContain(message.severity);

          // Severity should match the input
          expect(message.severity).toBe(severity);

          // Severity should be lowercase
          expect(message.severity).toBe(message.severity.toLowerCase());

          // Severity should not be empty
          expect(message.severity.length).toBeGreaterThan(0);
        }
      ),
      { numRuns: 20 }
    );
  });

  /**
   * Test metric values are properly represented
   */
  test('Metric values and thresholds are accurately represented', () => {
    fc.assert(
      fc.property(
        fc.record({
          currentValue: fc.double({ min: 0, max: 100000, noNaN: true }),
          threshold: fc.double({ min: 0, max: 100000, noNaN: true }),
        }),
        (config) => {
          const message = SNSNotificationHandler.createNotificationFromAlarm(
            'Test-Alarm',
            'Test alarm description',
            'TestMetric',
            config.currentValue,
            config.threshold,
            'warning',
            'TestDashboard',
            'us-east-1'
          );

          // Current value should be a finite number
          expect(Number.isFinite(message.currentValue)).toBe(true);
          expect(message.currentValue).toBe(config.currentValue);

          // Threshold should be a finite number
          expect(Number.isFinite(message.threshold)).toBe(true);
          expect(message.threshold).toBe(config.threshold);

          // Values should not be NaN
          expect(Number.isNaN(message.currentValue)).toBe(false);
          expect(Number.isNaN(message.threshold)).toBe(false);

          // Values should be non-negative
          expect(message.currentValue).toBeGreaterThanOrEqual(0);
          expect(message.threshold).toBeGreaterThanOrEqual(0);

          // Values should preserve precision
          expect(message.currentValue).toBeCloseTo(config.currentValue, 10);
          expect(message.threshold).toBeCloseTo(config.threshold, 10);
        }
      ),
      { numRuns: 20 }
    );
  });

  /**
   * Test timestamp validity
   */
  test('Notification timestamps are valid and recent', () => {
    fc.assert(
      fc.property(
        fc.record({
          alarmName: fc.string({ minLength: 5, maxLength: 100 }).filter(s => s.trim().length > 0),
        }),
        (config) => {
          const beforeCreation = Date.now();
          
          const message = SNSNotificationHandler.createNotificationFromAlarm(
            config.alarmName,
            'Test alarm description',
            'TestMetric',
            100,
            50,
            'warning',
            'TestDashboard',
            'us-east-1'
          );

          const afterCreation = Date.now();

          // Timestamp should be a valid ISO 8601 string
          const timestamp = new Date(message.timestamp);
          expect(timestamp.toISOString()).toBe(message.timestamp);

          // Timestamp should be recent (within test execution time)
          const timestampMs = timestamp.getTime();
          expect(timestampMs).toBeGreaterThanOrEqual(beforeCreation - 1000); // 1 second tolerance
          expect(timestampMs).toBeLessThanOrEqual(afterCreation + 1000); // 1 second tolerance

          // Timestamp should not be in the future
          expect(timestampMs).toBeLessThanOrEqual(Date.now() + 1000);

          // Timestamp should be parseable
          expect(Number.isNaN(timestampMs)).toBe(false);
        }
      ),
      { numRuns: 20 }
    );
  });

  /**
   * Test complete notification structure
   */
  test('Notification messages have complete and valid structure', () => {
    fc.assert(
      fc.property(
        fc.record({
          severity: fc.constantFrom<AlarmSeverity>('critical', 'warning', 'info'),
          alarmName: fc.string({ minLength: 5, maxLength: 100 }).filter(s => s.trim().length > 0),
          alarmDescription: fc.string({ minLength: 10, maxLength: 500 }).filter(s => s.trim().length > 0),
          metricName: fc.string({ minLength: 3, maxLength: 50 }).filter(s => s.trim().length > 0),
          currentValue: fc.double({ min: 0, max: 10000, noNaN: true }),
          threshold: fc.double({ min: 0, max: 10000, noNaN: true }),
          dashboardName: fc.string({ minLength: 3, maxLength: 50 }).filter(s => s.trim().length > 0),
          region: fc.constantFrom('us-east-1', 'us-west-2', 'eu-west-1'),
        }),
        (config) => {
          const message = SNSNotificationHandler.createNotificationFromAlarm(
            config.alarmName,
            config.alarmDescription,
            config.metricName,
            config.currentValue,
            config.threshold,
            config.severity,
            config.dashboardName,
            config.region
          );

          // Message should have exactly the expected properties
          const expectedProperties = [
            'severity',
            'alarmName',
            'alarmDescription',
            'metricName',
            'currentValue',
            'threshold',
            'timestamp',
            'dashboardLink',
            'remediationSteps'
          ];

          expectedProperties.forEach(prop => {
            expect(message).toHaveProperty(prop);
          });

          // Message should be serializable to JSON
          const serialized = JSON.stringify(message);
          expect(serialized).toBeTruthy();
          expect(serialized.length).toBeGreaterThan(0);

          // Deserialized message should match original
          const deserialized = JSON.parse(serialized);
          expect(deserialized.severity).toBe(message.severity);
          expect(deserialized.alarmName).toBe(message.alarmName);
          expect(deserialized.currentValue).toBe(message.currentValue);
          expect(deserialized.threshold).toBe(message.threshold);

          // Message should not contain undefined values
          Object.values(message).forEach(value => {
            expect(value).not.toBeUndefined();
          });

          // String fields should not be empty
          expect(message.severity.length).toBeGreaterThan(0);
          expect(message.alarmName.length).toBeGreaterThan(0);
          expect(message.alarmDescription.length).toBeGreaterThan(0);
          expect(message.metricName.length).toBeGreaterThan(0);
          expect(message.timestamp.length).toBeGreaterThan(0);
          expect(message.dashboardLink.length).toBeGreaterThan(0);
        }
      ),
      { numRuns: 20 }
    );
  });

  /**
   * Test with extreme metric values
   */
  test('Notifications handle extreme metric values correctly', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          { currentValue: 0, threshold: 0 },
          { currentValue: Number.MAX_SAFE_INTEGER, threshold: Number.MAX_SAFE_INTEGER },
          { currentValue: 0.000001, threshold: 0.000001 },
          { currentValue: 999999.999999, threshold: 1000000 },
        ),
        (config) => {
          const message = SNSNotificationHandler.createNotificationFromAlarm(
            'Test-Alarm',
            'Test alarm description',
            'TestMetric',
            config.currentValue,
            config.threshold,
            'warning',
            'TestDashboard',
            'us-east-1'
          );

          // Extreme values should be preserved
          expect(message.currentValue).toBe(config.currentValue);
          expect(message.threshold).toBe(config.threshold);

          // Values should remain finite
          expect(Number.isFinite(message.currentValue)).toBe(true);
          expect(Number.isFinite(message.threshold)).toBe(true);

          // Message should still be valid
          expect(message.severity).toBeDefined();
          expect(message.alarmName).toBeDefined();
          expect(message.remediationSteps.length).toBeGreaterThan(0);
        }
      ),
      { numRuns: 50 }
    );
  });

  /**
   * Test default remediation steps
   */
  test('Default remediation steps are provided for unknown alarm types', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 5, maxLength: 100 }).filter(s => {
          // Generate alarm names that don't match known patterns
          const s_lower = s.toLowerCase();
          return !s_lower.includes('lambda') &&
                 !s_lower.includes('api') &&
                 !s_lower.includes('dynamodb') &&
                 !s_lower.includes('latency') &&
                 !s_lower.includes('freetier') &&
                 !s_lower.includes('security') &&
                 !s_lower.includes('bruteforce') &&
                 s.trim().length > 0;
        }),
        (alarmName) => {
          const remediationSteps = SNSNotificationHandler.getRemediationSteps(alarmName);

          // Should always return remediation steps
          expect(Array.isArray(remediationSteps)).toBe(true);
          expect(remediationSteps.length).toBeGreaterThan(0);

          // Default steps should be generic but helpful
          remediationSteps.forEach(step => {
            expect(typeof step).toBe('string');
            expect(step.length).toBeGreaterThan(0);
          });

          // Should include references to CloudWatch
          const allStepsText = remediationSteps.join(' ').toLowerCase();
          expect(allStepsText).toContain('cloudwatch');
        }
      ),
      { numRuns: 20 }
    );
  });
});
