import { TranscribeStreamingClient, StartStreamTranscriptionCommand } from '@aws-sdk/client-transcribe-streaming';
import { mockClient } from 'aws-sdk-client-mock';
import { TranscribeEvent, TranscriptionConfig } from '../../src/types';
import { WebSocketConnectionPool } from '../../src/websocket-connection-pool';

const transcribe = mockClient(TranscribeStreamingClient);
const config: TranscriptionConfig = {
  languageOptions: ['en-US', 'hi-IN'], enablePartialResults: true, sampleRate: 16000, enableLanguageIdentification: false,
};
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
const failure = (name: string) => Object.assign(new Error(`${name} happened`), { name });
const starts = () => transcribe.commandCalls(StartStreamTranscriptionCommand);
const settle = () => jest.advanceTimersByTimeAsync(0);

let pool: WebSocketConnectionPool;

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  transcribe.reset();
  transcribe.on(StartStreamTranscriptionCommand).resolves({});
  pool = new WebSocketConnectionPool(new TranscribeStreamingClient({ region: 'us-east-1' }), logger);
});
afterEach(async () => {
  await pool.shutdown();
  jest.useRealTimers();
});

/** Results that arrive only after `open` is called, as they do from Transcribe. */
function lateResults(events: unknown[], end?: Error) {
  let open = () => undefined as void;
  const ready = new Promise<void>((resolve) => { open = resolve; });
  async function* stream() {
    await ready;
    yield* events;
    if (end) throw end;
  }
  transcribe.on(StartStreamTranscriptionCommand).resolves({ TranscriptResultStream: stream() as any });
  return () => open();
}

test('an open connection is reused', async () => {
  const first = await pool.acquireConnection('s', config);
  expect(await pool.acquireConnection('s', config)).toBe(first);
  expect(starts()).toHaveLength(1);
});

test('languages are only listed when Transcribe should detect them', async () => {
  await pool.acquireConnection('fixed', config);
  await pool.acquireConnection('detect', { ...config, enableLanguageIdentification: true });
  expect(starts()[0].args[0].input).toMatchObject({ LanguageCode: 'en-US', MediaSampleRateHertz: 16000, LanguageOptions: undefined });
  expect(starts()[1].args[0].input.LanguageOptions).toBe('en-US,hi-IN');
});

test('sound reaches Transcribe in the order it was sent', async () => {
  const connection = await pool.acquireConnection('s', config);
  await connection.sendAudio(Buffer.from([1, 2]));
  await connection.sendAudio(Buffer.from([3]));
  await connection.close();

  const heard: number[] = [];
  for await (const part of starts()[0].args[0].input.AudioStream!) heard.push(...part.AudioEvent!.AudioChunk!);
  expect(heard).toEqual([1, 2, 3]);
  await expect(connection.sendAudio(Buffer.from([4]))).rejects.toThrow('not open');
});

test('results and errors from Transcribe reach the listener', async () => {
  const open = lateResults([
    { TranscriptEvent: { Transcript: { Results: [{ ResultId: 'r1' }] } } },
    { TranscriptEvent: {} },
    { LimitExceededException: { name: 'LimitExceededException', message: 'slow down' } },
    { InternalFailureException: {} },
    { SomethingNew: {} },
  ]);
  const connection = await pool.acquireConnection('s', config);
  const events: TranscribeEvent[] = [];
  connection.onTranscriptEvent((event) => events.push(event));
  open();
  await settle();

  expect(events).toEqual([
    { type: 'transcript', transcript: { results: [{ ResultId: 'r1' }] } },
    { type: 'transcript', transcript: { results: [] } },
    { type: 'error', error: { code: 'LimitExceededException', message: 'slow down' } },
    { type: 'error', error: { code: 'UNKNOWN_ERROR', message: 'Unknown error occurred' } },
  ]);
});

test('a broken result stream closes the connection, and the next use opens a new one', async () => {
  const open = lateResults([], new Error('line dropped'));
  await pool.acquireConnection('s', config);
  expect(pool.isConnectionHealthy('s')).toBe(true);
  open();
  await settle();
  expect(pool.isConnectionHealthy('s')).toBe(false);

  await pool.acquireConnection('s', config);
  expect(starts()).toHaveLength(2);
});

test('a passing fault is retried after 1 and 2 seconds', async () => {
  transcribe.on(StartStreamTranscriptionCommand)
    .rejectsOnce(failure('ServiceUnavailableException')).rejectsOnce(failure('RequestTimeout')).resolves({});
  const connecting = pool.acquireConnection('s', config);
  await jest.advanceTimersByTimeAsync(999);
  expect(starts()).toHaveLength(1);
  await jest.advanceTimersByTimeAsync(1);
  expect(starts()).toHaveLength(2);
  await jest.advanceTimersByTimeAsync(2000);
  expect((await connecting).isOpen).toBe(true);
  expect(starts()).toHaveLength(3);
});

test.each(['ServiceUnavailableException', 'ThrottlingException', 'LimitExceededException'])(
  '%s stops after three tries instead of retrying for ever', async (name) => {
    transcribe.on(StartStreamTranscriptionCommand).rejects(failure(name));
    const result = expect(pool.acquireConnection('s', config)).rejects.toMatchObject({ code: name });
    await jest.advanceTimersByTimeAsync(60000);
    await result;
    expect(starts()).toHaveLength(3);
  });

test('a refused request is not retried', async () => {
  transcribe.on(StartStreamTranscriptionCommand).rejects(failure('AccessDeniedException'));
  await expect(pool.acquireConnection('s', config)).rejects.toMatchObject({ code: 'AccessDeniedException', retryable: false });
  expect(starts()).toHaveLength(1);
});

test('a quiet connection is unhealthy after 5 seconds and closed after 30', async () => {
  const connection = await pool.acquireConnection('s', config);
  await jest.advanceTimersByTimeAsync(5001);
  expect(pool.isConnectionHealthy('s')).toBe(false);
  expect(connection.isOpen).toBe(true);
  await jest.advanceTimersByTimeAsync(30000);
  expect(connection.isOpen).toBe(false);
  expect(pool.isConnectionHealthy('s')).toBe(false);
});

test('reconnecting closes the old connection and opens a new one', async () => {
  const old = await pool.acquireConnection('s', config);
  await jest.advanceTimersByTimeAsync(5);
  const fresh = await pool.reconnect('s', config);
  expect(old.isOpen).toBe(false);
  expect(fresh.isOpen).toBe(true);
  expect(fresh.connectionId).not.toBe(old.connectionId);
  expect((await pool.reconnect('never-seen', config)).isOpen).toBe(true);
});

test('releasing works even when the session is unknown or closing fails', async () => {
  await expect(pool.releaseConnection('never-seen')).resolves.toBeUndefined();
  const connection = await pool.acquireConnection('s', config);
  jest.spyOn(connection, 'close').mockRejectedValue(new Error('stuck'));
  await pool.releaseConnection('s');
  expect(pool.isConnectionHealthy('s')).toBe(false);
  expect(logger.error).toHaveBeenCalledWith('Error releasing connection', { sessionId: 's', error: 'stuck' });
});

test('shutting down closes every connection', async () => {
  const connections = [await pool.acquireConnection('a', config), await pool.acquireConnection('b', config)];
  await pool.shutdown();
  expect(connections.map((connection) => connection.isOpen)).toEqual([false, false]);
  expect(jest.getTimerCount()).toBe(0);
});
