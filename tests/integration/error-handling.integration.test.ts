/**
 * What callers and the app see when something goes wrong.
 */
import { GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import {
  alerts, APP_KEY, aws, CONNECTIONS, endCall, openCall, resetBackend, sendAudio, sendRaw, sendSpeech, sentToPhone, stored,
} from './backend';

const FRIENDLY = 'Hi grandma it is Priya, shall we have lunch together on Sunday after your walk';

beforeEach(resetBackend);
afterEach(() => jest.restoreAllMocks());

describe('opening and ending a call', () => {
  test.each([['no key', {}], ['a wrong key', { apiKey: 'guess' }]])('%s is refused and nothing is stored', async (_name, query) => {
    expect((await openCall('phone-1', query as Record<string, string>)).statusCode).toBe(401);
    expect(stored(CONNECTIONS)).toEqual([]);
  });

  test('a request with no connection id is refused', async () => {
    expect((await openCall(undefined as unknown as string)).statusCode).toBe(400);
    expect((await endCall(undefined as unknown as string)).statusCode).toBe(400);
  });

  test('a table that is down gives a plain 500 with no details', async () => {
    aws.tables.on(PutCommand).rejects(new Error('arn:aws:dynamodb secret table is down'));
    const reply = await openCall('phone-1', { apiKey: APP_KEY });
    expect(reply.statusCode).toBe(500);
    expect(reply.body).not.toMatch(/arn:aws|table/);
  });

  test('ending an unknown call is fine, and a refused lookup is reported', async () => {
    expect((await endCall('never-opened')).statusCode).toBe(200);
    aws.tables.on(QueryCommand).rejects(new Error('not authorized to perform Query'));
    expect((await endCall('phone-1')).statusCode).toBe(500);
  });
});

describe('messages during a call', () => {
  test.each<[string, string | undefined]>([
    ['no body', undefined],
    ['broken JSON', '{ invalid json }'],
    ['a list', '[]'],
    ['missing fields', '{"action":"audio"}'],
    ['an unknown action', JSON.stringify({ action: 'dance', callSessionId: 'c', timestamp: Date.now(), audioData: '', sequenceNumber: 1 })],
    ['empty speech', JSON.stringify({ action: 'transcript', callSessionId: 'c', text: '  ' })],
  ])('%s gets a 400, and the phone is told', async (_name, body) => {
    const reply = await sendRaw('phone-1', body);
    expect(reply.statusCode).toBe(400);
    const error = JSON.parse(reply.body);
    expect(error).toMatchObject({ type: 'error', code: 'VALIDATION_ERROR', message: expect.any(String), timestamp: expect.any(Number) });
    expect(sentToPhone('phone-1')).toEqual([error]);
  });

  test.each([
    ['too short', Buffer.alloc(100)],
    ['cut in the middle of a sample', Buffer.alloc(16001)],
    ['larger than 128 KB', Buffer.alloc(150 * 1024)],
  ])('sound that is %s gets a 400', async (_name, sound) => {
    expect((await sendAudio('phone-1', 'bad-sound', { audioData: sound.toString('base64') })).statusCode).toBe(400);
  });

  test('sound with an old time stamp gets a 400', async () => {
    expect((await sendAudio('phone-1', 'old-sound', { timestamp: Date.now() - 120000 })).statusCode).toBe(400);
  });

  test('a table that is down gives a 500, and the phone sees no internal details', async () => {
    aws.tables.on(PutCommand).rejects(new Error('DynamoDB arn:aws:dynamodb:us-east-1:000000000000:table/calls throttled'));
    const reply = await sendAudio('phone-1', 'no-table');
    expect(reply.statusCode).toBe(500);
    expect(reply.body).not.toMatch(/arn:aws|table\/calls|stack/i);
    expect(sentToPhone('phone-1').at(-1)).toMatchObject({ type: 'error', code: 'SERVICE_ERROR' });
  });

  test('when the scam check is down the phone hears it, and nobody is alarmed', async () => {
    aws.model.on(InvokeModelCommand).rejects(new Error('model is down'));
    expect((await sendSpeech('phone-1', 'no-model', FRIENDLY)).statusCode).toBe(200);
    expect(sentToPhone('phone-1').at(-1)).toMatchObject({ type: 'fraud_analysis', threatLevel: 'CAUTION', evidence: 'insufficient', confidence: 0 });
    expect(alerts()).toEqual([]);
  });

  test('sound is still handled when the settings and secrets cannot be read', async () => {
    aws.settings.rejects(new Error('no settings'));
    aws.secrets.on(GetSecretValueCommand).rejects(new Error('no secrets'));
    expect((await sendAudio('phone-1', 'no-settings')).statusCode).toBe(200);
  });
});
