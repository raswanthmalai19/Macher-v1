/**
 * Property-Based Tests for Notification Manager
 * 
 * Requirements: 9.1, 9.2, 9.3, 9.4, 9.6
 */

import * as fc from 'fast-check';
import { NotificationManager } from '../../../pipeline/notify/NotificationManager';
import type { NotificationPayload } from '../../../pipeline/types';

jest.mock('../../../pipeline/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const payloads: fc.Arbitrary<NotificationPayload> = fc.record({
  type: fc.constantFrom('success' as const, 'failure' as const, 'warning' as const, 'approval_required' as const),
  priority: fc.constantFrom('critical' as const, 'high' as const, 'medium' as const, 'low' as const),
  environment: fc.constantFrom('dev' as const, 'staging' as const, 'production' as const),
  commitHash: fc.hexaString({ minLength: 7, maxLength: 40 }),
  timestamp: fc.date({ min: new Date('2020-01-01'), max: new Date('2040-01-01'), noInvalidDate: true }),
  message: fc.string({ minLength: 1, maxLength: 100 }),
  details: fc.constant({}),
  logsUrl: fc.webUrl(),
});

describe('Notification Manager Property Tests', () => {
  const manager = new NotificationManager();

  /**
   * Property 40: Comprehensive notification content
   * Validates: Requirements 9.1, 9.2, 9.3, 9.6
   */
  test('Property 40: notifications should contain all required metadata', () => {
    fc.assert(
      fc.property(payloads, (payload) => {
        const notification = manager.formatNotificationMessage(payload);

        expect(notification).toContain(payload.environment);
        expect(notification).toContain(payload.commitHash.substring(0, 8));
        expect(notification).toContain(payload.timestamp.toISOString());
        expect(notification).toContain(payload.priority);
        expect(notification).toContain(payload.message);
        expect(notification).toContain(payload.logsUrl);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * Property 41: Slack delivery
   * Validates: Requirements 9.4
   */
  test('Property 41: a Slack message should count as sent only when Slack accepts it', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    try {
      await fc.assert(
        fc.asyncProperty(payloads, fc.integer({ min: 200, max: 599 }), async (payload, status) => {
          const ok = status < 300;
          fetchMock.mockResolvedValue({ ok, status, statusText: '' } as Response);

          const sent = await manager.sendSlackNotification('https://slack.example.com/hook', payload).then(
            () => true,
            () => false
          );

          expect(sent).toBe(ok);
        }),
        { numRuns: 100 }
      );
    } finally {
      fetchMock.mockRestore();
    }
  });
});
