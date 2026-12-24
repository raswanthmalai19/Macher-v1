import { CloudWatchClient, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { mockClient } from 'aws-sdk-client-mock';
import { AudioStreamHandler } from '../../src/audio-stream-handler';
import { CloudWatchMetrics } from '../../src/cloudwatch-metrics';
import { ErrorHandler } from '../../src/error-handler';
import { AudioChunk } from '../../src/types';

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
beforeEach(() => jest.clearAllMocks());

describe('errors', () => {
  const errors = new ErrorHandler(logger);

  test('each kind of error says what it is and whether to try again', () => {
    expect(errors.createConnectionError('line dropped')).toMatchObject({ category: 'connection', retryable: true });
    expect(errors.createConnectionError('line dropped', false).retryable).toBe(false);
    expect(errors.createValidationError('bad sound', { size: 0 })).toMatchObject({ category: 'validation', retryable: false, details: { size: 0 } });
    expect(errors.createApiError('busy', 'Busy')).toMatchObject({ category: 'api', code: 'Busy', retryable: false });
    expect(errors.createInternalError('oops')).toMatchObject({ category: 'internal', code: 'INTERNAL_ERROR' });
  });

  test('a plain error is never retried', () => {
    expect(errors.isRetryable(new Error('x'))).toBe(false);
    expect(errors.isRateLimitError(new Error('x'))).toBe(false);
    expect(errors.isRetryable(errors.createConnectionError('x'))).toBe(true);
  });

  test.each([
    [{ name: 'ThrottlingException', message: 'slow down' }, 'ThrottlingException', true, true],
    [{ code: 'RequestTimeout', name: 'Error' }, 'RequestTimeout', true, false],
    [{ name: 'AccessDeniedException' }, 'AccessDeniedException', false, false],
    [{}, 'UNKNOWN_ERROR', false, false],
  ])('%j from Transcribe is read correctly', (error, code, retryable, rateLimited) => {
    const parsed = errors.parseTranscribeError(error);
    expect(parsed).toMatchObject({ code, retryable });
    expect(parsed.message).toBeTruthy();
    expect(errors.isRateLimitError(parsed)).toBe(rateLimited);
  });

  test('the reply for an error names the session', () => {
    expect(errors.handleError(errors.createApiError('busy', 'Busy', true), 's')).toMatchObject({
      status: 'error', errorType: 'api', errorCode: 'Busy', sessionId: 's', retryable: true,
    });
    expect(errors.handleError(new TypeError('oops'), 's')).toMatchObject({
      errorType: 'internal', errorCode: 'INTERNAL_ERROR', details: { originalError: 'TypeError' },
    });
  });
});

describe('metrics', () => {
  const cloudwatch = mockClient(CloudWatchClient);
  const metrics = new CloudWatchMetrics(new CloudWatchClient({ region: 'us-east-1' }), logger);
  const sent = () => cloudwatch.commandCalls(PutMetricDataCommand)
    .flatMap((call) => call.args[0].input.MetricData!.map(({ MetricName, Value }) => [MetricName, Value]));
  beforeEach(() => cloudwatch.reset());

  test('every number is sent under its own name', async () => {
    cloudwatch.on(PutMetricDataCommand).resolves({});
    await metrics.publishLatency('s', 120);
    await metrics.publishConfidence('s', 0.9);
    await metrics.publishThroughput('s', 10);
    await metrics.publishError('s', 'api');
    expect(sent()).toEqual([
      ['TranscriptionLatency', 120], ['TranscriptionConfidence', 0.9], ['AudioThroughput', 10], ['TranscriptionErrors', 1],
    ]);
  });

  test('a call is never broken by metrics that cannot be sent', async () => {
    cloudwatch.on(PutMetricDataCommand).rejects(new Error('no access'));
    await expect(metrics.publishLatency('s', 1)).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith('Failed to publish CloudWatch metrics', { error: 'no access', metricCount: 1 });
  });
});

describe('sound on its way to Transcribe', () => {
  const chunk = (bytes: number, over = {}): AudioChunk => ({
    data: Buffer.alloc(bytes, 1), timestamp: 0, sequenceNumber: 1,
    format: { sampleRate: 16000, bitDepth: 16, channels: 1, encoding: 'pcm', ...over },
  });
  let sound: AudioStreamHandler;
  let sendAudio: jest.Mock;
  beforeEach(() => {
    sendAudio = jest.fn(async () => undefined);
    sound = new AudioStreamHandler(logger);
    sound.initializeStream('s', { connectionId: 'c', sendAudio } as any);
  });
  const sizes = () => sendAudio.mock.calls.map(([data]) => data.length);

  test('short pieces are collected until there is a tenth of a second', async () => {
    await sound.bufferAndStream('s', chunk(1600));
    expect(sizes()).toEqual([]);
    await sound.bufferAndStream('s', chunk(1600));
    expect(sizes()).toEqual([3200]);
  });

  test('what is left is sent when the call ends', async () => {
    await sound.bufferAndStream('s', chunk(100));
    await sound.cleanup('s');
    expect(sizes()).toEqual([100]);
    await expect(sound.bufferAndStream('s', chunk(100))).rejects.toThrow('No buffer found');
  });

  test('only the last ten tiny pieces are kept', async () => {
    for (let i = 0; i < 11; i++) await sound.bufferAndStream('s', chunk(2));
    expect(logger.warn).toHaveBeenCalledWith('Buffer overflow: oldest chunk dropped', expect.anything());
    await sound.flushBuffer('s');
    expect(sizes()).toEqual([20]);
  });

  test('empty sound is refused', async () => {
    await expect(sound.bufferAndStream('s', chunk(0))).rejects.toMatchObject({ category: 'validation' });
  });

  test('every wrong format detail is named', () => {
    const check = sound.validateAudioFormat(chunk(2, { sampleRate: 8000, bitDepth: 8, channels: 2, encoding: 'mp3' }));
    expect(check).toMatchObject({ isValid: false, requiresConversion: true });
    expect(check.errors).toHaveLength(4);
  });

  test('a send that fails is passed on to the caller', async () => {
    sendAudio.mockRejectedValue(new Error('line dropped'));
    await expect(sound.bufferAndStream('s', chunk(3200))).rejects.toThrow('line dropped');
  });

  test('a session that lost its connection is refused', async () => {
    sound.initializeStream('s', { connectionId: 'c' } as any);
    (sound as any).connections.delete('s');
    await expect(sound.bufferAndStream('s', chunk(10))).rejects.toThrow('No connection found');
  });
});
