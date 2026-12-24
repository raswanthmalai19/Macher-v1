import { TranscribeStreamingClient, StartStreamTranscriptionCommand } from '@aws-sdk/client-transcribe-streaming';
import { CloudWatchClient } from '@aws-sdk/client-cloudwatch';
import { mockClient } from 'aws-sdk-client-mock';
import { handler } from '../../src/index';

jest.mock('aws-xray-sdk-core', () => ({ captureAWSv3Client: (client: unknown) => client }));

const transcribe = mockClient(TranscribeStreamingClient);
const metrics = mockClient(CloudWatchClient);
const FORMAT = { sampleRate: 16000, bitDepth: 16, channels: 1, encoding: 'pcm' };

async function post(path: string, body?: unknown, method = 'POST') {
  const reply: any = await handler({
    rawPath: `/transcription${path}`,
    requestContext: { requestId: 'request-1', http: { method, path } },
    body: typeof body === 'string' || body === undefined ? body : JSON.stringify(body),
  } as any);
  return { status: reply.statusCode, body: JSON.parse(reply.body) };
}
const start = (sessionId: string) => post('/start', { sessionId, callId: 'call-1', audioFormat: FORMAT });
const audio = (sessionId: string, bytes = 3200) => post('/audio', {
  sessionId,
  audioChunk: { data: Buffer.alloc(bytes, 1).toString('base64'), timestamp: Date.now(), sequenceNumber: 1, format: FORMAT },
});

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  transcribe.reset();
  metrics.reset();
  metrics.onAnyCommand().resolves({});
  transcribe.on(StartStreamTranscriptionCommand).resolves({});
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test('a session can be started, fed with sound and ended', async () => {
  expect(await start('s-1')).toMatchObject({ status: 200, body: { sessionId: 's-1', status: 'started' } });
  expect(await audio('s-1')).toMatchObject({ status: 200, body: { status: 'accepted' } });
  expect(await post('/end', { sessionId: 's-1' })).toMatchObject({
    status: 200, body: { sessionId: 's-1', transcript: { fullText: '' }, metrics: { totalAudioChunks: 1 } },
  });
});

test.each(['/start', '/audio', '/end'])('%s refuses broken JSON', async (path) => {
  expect(await post(path, '{ nope')).toMatchObject({
    status: 400, body: { errorType: 'validation', errorCode: 'INVALID_JSON', retryable: false },
  });
});

test.each(['/start', '/audio', '/end'])('%s refuses a request without its fields', async (path) => {
  const reply = await post(path, {});
  expect(reply).toMatchObject({ status: 400, body: { errorCode: 'INVALID_REQUEST' } });
  expect(reply.body.details.errors.length).toBeGreaterThan(0);
});

test('an empty body is refused', async () => {
  expect((await post('/start')).status).toBe(400);
});

test('an unknown address or method gets a 404', async () => {
  expect(await post('/dance', {})).toMatchObject({ status: 404, body: { errorCode: 'ROUTE_NOT_FOUND' } });
  expect((await post('/start', {}, 'GET')).status).toBe(404);
});

test('a session that already runs cannot be started again', async () => {
  await start('s-2');
  expect(await start('s-2')).toMatchObject({
    status: 500, body: { errorCode: 'SESSION_START_FAILED', errorMessage: expect.stringContaining('already exists') },
  });
  await post('/end', { sessionId: 's-2' });
});

test('sound for a session that does not exist is reported', async () => {
  expect(await audio('missing')).toMatchObject({
    status: 500, body: { errorCode: 'AUDIO_PROCESSING_FAILED', sessionId: 'missing', retryable: true },
  });
});

test('ending a session that does not exist is reported', async () => {
  expect(await post('/end', { sessionId: 'missing' })).toMatchObject({
    status: 500, body: { errorCode: 'INTERNAL_ERROR', sessionId: 'missing' },
  });
});

test('a request without the usual envelope does not crash the function', async () => {
  const reply: any = await handler({ rawPath: '', requestContext: { requestId: 'r', http: { method: 'POST' } } } as any);
  expect(reply.statusCode).toBe(404);
});
