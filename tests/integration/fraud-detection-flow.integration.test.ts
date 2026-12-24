/**
 * What happens, end to end, when a caller tries a scam.
 */
import { GoneException, PostToConnectionCommand } from '@aws-sdk/client-apigatewaymanagementapi';
import { PublishCommand } from '@aws-sdk/client-sns';
import {
  alerts, aws, events, everySave, modelSays, resetBackend, sendSpeech, sentToPhone, written,
} from './backend';

const SCAM = 'This is your bank, your account will be closed today, please share your OTP with me right now';
const POLITE = 'Thank you so much for your time today, have a lovely evening and please take care';
const danger = (over = {}) => modelSays({
  riskScore: 95, quote: 'share your OTP with me right now', reasoning: 'Asks for a one-time code',
  fraudIndicators: [{ type: 'PERSONAL_INFO_REQUEST', description: 'Asks for a code', confidence: 0.9 }], ...over,
});
const lastRating = (phone: string) => sentToPhone(phone).filter((message) => message.type === 'fraud_analysis').at(-1);

beforeEach(resetBackend);
afterEach(() => jest.restoreAllMocks());

describe('a scam call', () => {
  test('the phone gets a DANGER warning with the reason', async () => {
    danger();
    const reply = await sendSpeech('phone-1', 'scam-1', SCAM);

    expect(JSON.parse(reply.body)).toMatchObject({ fraudDetected: true, fraudScore: 95 });
    expect(lastRating('phone-1')).toMatchObject({
      callSessionId: 'scam-1', threatLevel: 'DANGER', riskScore: 95, evidence: 'sufficient',
      reasoning: 'Asks for a one-time code',
      fraudIndicators: [{ type: 'PERSONAL_INFO_REQUEST', description: 'Asks for a code' }],
    });
  });

  test('the family alert and the event carry the score and nothing that was said', async () => {
    danger();
    await sendSpeech('phone-1', 'scam-2', SCAM);

    expect(alerts()).toEqual([
      { sessionId: 'scam-2', timestamp: expect.any(Number), fraudScore: 95, message: expect.any(String), actionRequired: true },
    ]);
    expect(events()).toEqual([expect.objectContaining({
      EventBusName: 'macher-events', DetailType: 'Fraud Detected',
      Detail: expect.objectContaining({ sessionId: 'scam-2', fraudScore: 95, fraudDetected: true }),
    })]);
    expect(JSON.stringify([alerts(), events()])).not.toMatch(/OTP|bank/i);
  });

  test('phone and card numbers are hidden in the stored record', async () => {
    danger();
    await sendSpeech('phone-1', 'scam-3', `${SCAM}, my card is 4111 1111 1111 1111 and my number is 555-123-4567`);

    const record = everySave().find((item) => item.redactedSnippet);
    expect(record).toMatchObject({ callSessionId: 'scam-3', threatLevel: 'DANGER', riskScore: 95 });
    expect(record.redactedSnippet).not.toMatch(/4111|555-123-4567/);
    expect(written().join('')).not.toMatch(/4111|555-123-4567/);
  });

  test('a scary rating without proof asks for care and raises no alert', async () => {
    danger({ quote: 'send me five hundred dollars in gift cards' });
    await sendSpeech('phone-1', 'scam-4', SCAM);

    expect(lastRating('phone-1')).toMatchObject({ threatLevel: 'CAUTION', riskScore: 60, evidence: 'unproven' });
    expect(alerts()).toEqual([]);
    expect(events()[0].DetailType).toBe('Processing Complete');
  });

  test.each([[33, 'SAFE'], [34, 'CAUTION'], [66, 'CAUTION'], [67, 'DANGER']])(
    'a score of %i is %s', async (riskScore, threatLevel) => {
      danger({ riskScore });
      await sendSpeech('phone-1', `edge-${riskScore}`, SCAM);
      expect(lastRating('phone-1')).toMatchObject({ riskScore, threatLevel });
      expect(alerts()).toHaveLength(threatLevel === 'DANGER' ? 1 : 0);
    });

  test('a caller who turns polite does not get back to SAFE', async () => {
    danger();
    await sendSpeech('phone-1', 'scam-5', SCAM);
    modelSays({ riskScore: 0 });
    await sendSpeech('phone-1', 'scam-5', POLITE);
    expect(lastRating('phone-1')).toMatchObject({ threatLevel: 'CAUTION', riskScore: 34 });
  });

  test('calls at the same time do not mix', async () => {
    danger();
    await Promise.all([1, 2, 3].map((n) => sendSpeech(`phone-${n}`, `same-time-${n}`, SCAM)));
    [1, 2, 3].forEach((n) => {
      const ratings = sentToPhone(`phone-${n}`).filter((message) => message.type === 'fraud_analysis');
      expect(ratings.map((message) => message.callSessionId)).toEqual([`same-time-${n}`]);
    });
    expect(alerts().map((alert) => alert.sessionId).sort()).toEqual(['same-time-1', 'same-time-2', 'same-time-3']);
  });

  test('the phone is still warned when the family alert cannot be sent', async () => {
    danger();
    aws.alerts.on(PublishCommand).rejects(new Error('topic is down'));
    expect((await sendSpeech('phone-1', 'scam-6', SCAM)).statusCode).toBe(200);
    expect(lastRating('phone-1').threatLevel).toBe('DANGER');
  });

  test('the family alert still goes out when the phone has gone', async () => {
    danger();
    aws.phone.on(PostToConnectionCommand).rejects(new GoneException({ message: 'gone', $metadata: {} }));
    expect((await sendSpeech('phone-1', 'scam-7', SCAM)).statusCode).toBe(200);
    expect(alerts()).toHaveLength(1);
  });
});
