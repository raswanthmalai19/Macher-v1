/**
 * Calls where the phone sends sound and the backend writes down what was said.
 */
import { StartStreamTranscriptionCommand } from '@aws-sdk/client-transcribe-streaming';
import { alerts, aws, backgroundWork, callerSays, modelSays, resetBackend, sendAudio, sentToPhone, written } from './backend';

const ONE_SECOND = { audioData: Buffer.alloc(32000).toString('base64') };
const SCAM = 'This is your bank, your account will be closed today, please share your OTP with me right now';
const last = () => sentToPhone('phone-1').at(-1);
const listen = async (call: string, over = {}) => {
  expect((await sendAudio('phone-1', call, { ...ONE_SECOND, ...over })).statusCode).toBe(200);
  await backgroundWork();
};

beforeEach(resetBackend);
afterEach(() => jest.restoreAllMocks());

test('a scam that is only heard is written down, rated and shown on the phone', async () => {
  callerSays('This is your...', SCAM);
  modelSays({ riskScore: 95, quote: 'share your OTP with me right now', reasoning: 'Asks for a one-time code' });
  await listen('heard-1');

  expect(sentToPhone('phone-1')).toContainEqual(expect.objectContaining({ type: 'transcription', transcript: SCAM, isFinal: true }));
  expect(last()).toMatchObject({ type: 'fraud_analysis', threatLevel: 'DANGER', riskScore: 95 });

  // The rating is ready after the reply to that sound, so the alert follows the next piece
  await listen('heard-1', { audioData: Buffer.alloc(16000).toString('base64') });
  expect(alerts()).toEqual([expect.objectContaining({ sessionId: 'heard-1', fraudScore: 95 })]);
});

test('what was heard is never written to the logs', async () => {
  callerSays(SCAM);
  await listen('heard-2');
  expect(written().length).toBeGreaterThan(5);
  expect(written().join('')).not.toMatch(/your bank|OTP/);
});

test('half a second of sound waits for more before it is sent on', async () => {
  const half = { audioData: Buffer.alloc(16000).toString('base64') };
  await listen('heard-3', half);
  expect(aws.transcribe.commandCalls(StartStreamTranscriptionCommand)).toHaveLength(0);
  await listen('heard-3', half);
  expect(aws.transcribe.commandCalls(StartStreamTranscriptionCommand)).toHaveLength(1);
  expect(aws.transcribe.commandCalls(StartStreamTranscriptionCommand)[0].args[0].input).toMatchObject({
    MediaSampleRateHertz: 16000, MediaEncoding: 'pcm', LanguageCode: 'en-US',
  });
});

test('words that were never finished still count', async () => {
  callerSays('hello is anybody there...');
  await listen('heard-4');
  expect(last()).toMatchObject({ transcript: 'hello is anybody there', isFinal: true });
});

test('silence is shown as silence', async () => {
  await listen('heard-5');
  expect(last()).toMatchObject({ type: 'transcription', transcript: '(silence)', isFinal: false });
});

test('when Transcribe is not switched on, the phone is left to its own speech recognition', async () => {
  aws.transcribe.on(StartStreamTranscriptionCommand).rejects(new Error('The AWS Access Key Id needs a subscription for the service'));
  await listen('heard-6');
  expect(sentToPhone('phone-1').filter((message) => message.type === 'error')).toEqual([]);
});

test('any other Transcribe fault is reported to the phone in plain words', async () => {
  aws.transcribe.on(StartStreamTranscriptionCommand).rejects(new Error('arn:aws:transcribe broke'));
  await listen('heard-7');
  expect(last()).toEqual({ type: 'error', code: 'TRANSCRIPTION_ERROR', message: 'Failed to transcribe audio', timestamp: expect.any(Number) });
});

test('a result stream that breaks is reported too', async () => {
  aws.transcribe.on(StartStreamTranscriptionCommand).callsFake(async () => ({
    // eslint-disable-next-line require-yield
    TranscriptResultStream: (async function* () { throw new Error('line dropped'); })(),
  }));
  await listen('heard-8');
  expect(last()).toMatchObject({ code: 'TRANSCRIPTION_ERROR' });
});
