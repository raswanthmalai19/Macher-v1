/**
 * One call from start to end: connect, talk, disconnect.
 */
import {
  APP_KEY, aws, CALLS, CONNECTIONS, endCall, openCall, resetBackend, sendAudio, sendSpeech, sentToPhone, stored, written,
} from './backend';

const FRIENDLY = 'Hi grandma it is Priya, shall we have lunch together on Sunday after your walk';

beforeEach(resetBackend);
afterEach(() => jest.restoreAllMocks());

describe('a call from start to end', () => {
  test('opening a call stores an active connection that expires in a day', async () => {
    expect((await openCall('phone-1', { apiKey: APP_KEY, callSessionId: 'call-1' })).statusCode).toBe(200);

    const [connection] = stored(CONNECTIONS);
    expect(connection).toMatchObject({ connectionId: 'phone-1', callSessionId: 'call-1', status: 'active' });
    expect(connection.ttl - Date.now() / 1000).toBeCloseTo(86400, -2);
  });

  test('the key is checked and never stored or logged', async () => {
    await openCall('phone-1');
    expect(JSON.stringify(stored(CONNECTIONS))).not.toContain(APP_KEY);
    expect(written().join('')).not.toContain(APP_KEY);
  });

  test('speech is shown back on the phone and rated', async () => {
    await openCall('phone-1');
    const reply = await sendSpeech('phone-1', 'call-friendly', FRIENDLY);

    expect(reply.statusCode).toBe(200);
    expect(sentToPhone('phone-1')).toEqual([
      expect.objectContaining({ type: 'transcription', transcript: FRIENDLY }),
      expect.objectContaining({ type: 'fraud_analysis', threatLevel: 'SAFE', riskScore: 0, evidence: 'sufficient' }),
    ]);
  });

  test('a few words are not enough to rate, and the phone is told so', async () => {
    await sendSpeech('phone-1', 'call-short', 'Hello who is this');
    expect(sentToPhone('phone-1').at(-1)).toMatchObject({ type: 'fraud_analysis', evidence: 'insufficient' });
  });

  test('half-finished sentences are not counted as speech', async () => {
    await sendSpeech('phone-1', 'call-partial', FRIENDLY, false);
    expect(sentToPhone('phone-1')).toEqual([]);
  });

  test('sound is accepted, and a record of it is kept without the sound', async () => {
    const audioData = Buffer.alloc(16000, 7).toString('base64');
    expect((await sendAudio('phone-1', 'call-sound', { audioData, sequenceNumber: 1 })).statusCode).toBe(200);

    const record = stored(CALLS).find((row) => row.audioChunkSize);
    expect(record).toMatchObject({ callSessionId: 'call-sound', connectionId: 'phone-1', audioChunkSize: 16000 });
    expect(record!.ttl - Date.now() / 1000).toBeCloseTo(86400, -2);
    expect(JSON.stringify(stored(CALLS))).not.toContain(audioData.slice(0, 100));
    expect(written().join('')).not.toContain(audioData.slice(0, 100));
  });

  test('after a reconnect, warnings go to the new connection', async () => {
    await sendSpeech('phone-1', 'call-moved', 'Hello');
    await sendSpeech('phone-2', 'call-moved', FRIENDLY);
    expect(sentToPhone('phone-2').at(-1)).toMatchObject({ type: 'fraud_analysis', evidence: 'sufficient' });
  });

  test('ending a call marks that connection, and only that one', async () => {
    await openCall('phone-1');
    await openCall('phone-2');
    expect((await endCall('phone-1')).statusCode).toBe(200);

    const byId = Object.fromEntries(stored(CONNECTIONS).map((row) => [row.connectionId, row]));
    expect(byId['phone-1']).toMatchObject({ status: 'disconnected', disconnectedAt: expect.any(Number) });
    expect(byId['phone-2'].status).toBe('active');
  });

  test('every log line is JSON with a time and a level', async () => {
    await openCall('phone-1');
    await sendSpeech('phone-1', 'call-logs', FRIENDLY);
    await endCall('phone-1');

    const lines = written().map((line) => JSON.parse(line));
    expect(lines.length).toBeGreaterThan(5);
    expect(lines.filter((line) => line.connectionId === 'phone-1' && line.timestamp).length).toBeGreaterThan(5);
    lines.forEach((line) => expect(['INFO', 'WARN', 'ERROR']).toContain(line.level));
    expect(aws.phone.calls().length).toBe(2);
  });
});
