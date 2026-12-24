/**
 * Unit Tests for NotificationManager
 * Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6
 */

import { NotificationManager } from '../../../pipeline/notify/NotificationManager';
import type { NotificationPayload } from '../../../pipeline/types';

jest.mock('../../../pipeline/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const payload: NotificationPayload = {
  type: 'success',
  priority: 'low',
  environment: 'production',
  commitHash: 'abc1234def',
  timestamp: new Date('2026-01-01T00:00:00Z'),
  message: 'Deployed',
  details: { duration: 12 },
  logsUrl: 'https://example.com/logs',
};

describe('NotificationManager Unit Tests', () => {
  let manager: NotificationManager;
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    manager = new NotificationManager();
    // Nothing in this file may reach the network
    fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200 } as Response);
  });

  afterEach(() => {
    fetchMock.mockRestore();
  });

  test('should send Slack notification', async () => {
    await manager.sendSlackNotification('https://slack.example.com/hook', payload);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe('https://slack.example.com/hook');
    expect(request.method).toBe('POST');
    const body = JSON.parse(request.body);
    expect(body.text).toContain('Deployed');
    expect(body.attachments[0].fields).toContainEqual({
      title: 'Environment',
      value: 'production',
      short: true,
    });
  });

  test('should fail when Slack turns the message down', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404, statusText: 'Not Found' } as Response);

    await expect(
      manager.sendSlackNotification('https://slack.example.com/hook', payload)
    ).rejects.toThrow('404');
  });

  test('should format notification with metadata', () => {
    const notification = manager.formatNotificationMessage(payload);

    expect(notification).toContain('production');
    expect(notification).toContain('abc1234d');
    expect(notification).toContain('2026-01-01T00:00:00.000Z');
    expect(notification).toContain('Deployed');
    expect(notification).toContain('duration: 12');
    expect(notification).toContain('https://example.com/logs');
  });

  test('should add metrics without changing the original notification', () => {
    const now = new Date();
    const withMetrics = manager.includeDeploymentMetrics(payload, {
      stackName: 'production',
      period: { start: now, end: now },
      errorRate: 0.015,
      latencyP50: 40,
      latencyP99: 900,
      requestCount: 200,
      healthy: true,
    });

    expect(withMetrics.details).toMatchObject({
      duration: 12,
      metrics: { errorRate: '1.50%', latencyP99: '900ms', healthy: true },
    });
    expect(payload.details).toEqual({ duration: 12 });
  });

  test('should prepare an email that names the environment and the result', async () => {
    const write = jest.spyOn(manager as any, 'sendEmail');
    const to = { recipients: ['team@example.com'], from: 'macher@example.com' };
    await manager.sendEmailNotification(to, payload);

    const [config, subject, body] = write.mock.calls[0] as [unknown, string, string];
    expect(config).toBe(to);
    expect(subject).toMatch(/^\[MACHER PRODUCTION\] .*: Deployed$/);
    expect(body).toContain('abc1234def');
    expect(body).toContain('https://example.com/logs');

    write.mockRejectedValueOnce(new Error('mail server is down'));
    await expect(manager.sendEmailNotification(to, payload)).rejects.toThrow('mail server is down');
  });
});
