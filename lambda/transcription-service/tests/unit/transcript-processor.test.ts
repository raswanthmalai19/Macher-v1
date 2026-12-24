import { TranscriptProcessor } from '../../src/transcript-processor';

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
const result = (ResultId: string, Transcript: string, at = 0, over: Record<string, unknown> = {}) => ({
  ResultId, IsPartial: false,
  Alternatives: [{
    Transcript, Confidence: '0.95',
    Items: [{ Content: Transcript, StartTime: `${at}`, EndTime: `${at + 1}`, Type: 'pronunciation', Confidence: '0.95' }],
  }],
  ...over,
});

let processor: TranscriptProcessor;
const hear = (...results: unknown[]) =>
  processor.processTranscriptEvent('s', { type: 'transcript', transcript: { results } } as any);

beforeEach(() => {
  jest.clearAllMocks();
  processor = new TranscriptProcessor(logger);
  processor.initializeSession('s');
});

test('final results are put in the order they were spoken', async () => {
  await hear(result('b', 'world', 5), result('a', 'hello', 1));
  expect(processor.getCurrentTranscript('s')).toMatchObject({
    fullText: 'hello world', duration: 5, averageConfidence: 0.95, detectedLanguage: 'en-US',
  });
});

test('a session where nobody spoke has an empty transcript', () => {
  expect(processor.getCurrentTranscript('s')).toEqual({
    fullText: '', segments: [], detectedLanguage: 'en-US', averageConfidence: 0, duration: 0,
  });
});

test('half-finished results are announced but not kept', async () => {
  const partial = jest.fn();
  const final = jest.fn();
  processor.onPartialResult('s', partial);
  processor.onFinalResult('s', final);
  await hear(result('a', 'hel', 0, { IsPartial: true }));
  expect(processor.getCurrentTranscript('s').fullText).toBe('');
  await hear(result('a', 'hello'));

  expect(partial).toHaveBeenCalledWith(expect.objectContaining({ text: 'hel', isPartial: true, isFinal: false }));
  expect(final).toHaveBeenCalledWith(expect.objectContaining({ text: 'hello', isPartial: false, isFinal: true }));
});

test('one failing listener does not stop the others', async () => {
  const good = jest.fn();
  const bad = () => { throw new Error('listener broke'); };
  processor.onPartialResult('s', bad);
  processor.onPartialResult('s', good);
  processor.onFinalResult('s', bad);
  processor.onFinalResult('s', good);
  await hear(result('a', 'hel', 0, { IsPartial: true }), result('a', 'hello'));
  expect(good).toHaveBeenCalledTimes(2);
  expect(logger.error).toHaveBeenCalledTimes(2);
});

test('results with nothing in them are skipped, and missing details get defaults', async () => {
  await hear({ ResultId: 'x' }, { ResultId: 'y', Alternatives: [] }, { Alternatives: [{}] },
    { ResultId: 'z', Alternatives: [{ Items: [{ Type: 'punctuation' }] }] });
  const { segments } = processor.getCurrentTranscript('s');
  expect(segments).toHaveLength(2);
  expect(segments[0]).toMatchObject({ text: '', confidence: 0, items: [] });
  expect(segments[1].items).toEqual([{ content: '', startTime: 0, endTime: 0, type: 'punctuation', confidence: 0 }]);
});

test('unsure segments are listed', async () => {
  await hear(result('a', 'clear'), result('b', 'mumble', 2, { Alternatives: [{ Transcript: 'mumble', Confidence: '0.4' }] }));
  expect(processor.getLowConfidenceSegments('s').map((segment) => segment.text)).toEqual(['mumble']);
});

test('the detected language is used from then on, with a warning when unsure', async () => {
  const detect = (languageConfidence: number) =>
    processor.processTranscriptEvent('s', { type: 'metadata', metadata: { languageCode: 'hi-IN', languageConfidence } } as any);
  await detect(0.9);
  expect(logger.warn).not.toHaveBeenCalled();
  await detect(0.5);
  expect(logger.warn).toHaveBeenCalledTimes(1);
  await hear(result('a', 'namaste'));
  expect(processor.getCurrentTranscript('s')).toMatchObject({ detectedLanguage: 'hi-IN', segments: [{ languageCode: 'hi-IN' }] });
});

test('an error or an empty event changes nothing', async () => {
  await processor.processTranscriptEvent('s', { type: 'error', error: { code: 'X', message: 'broken' } });
  await processor.processTranscriptEvent('s', { type: 'metadata' });
  await processor.processTranscriptEvent('s', { type: 'transcript' });
  expect(processor.getCurrentTranscript('s').segments).toEqual([]);
  expect(logger.error).toHaveBeenCalledTimes(1);
});

test('an unknown or cleaned-up session is refused everywhere', async () => {
  processor.cleanup('s');
  await expect(hear()).rejects.toThrow('No transcript state found');
  expect(() => processor.getCurrentTranscript('s')).toThrow('No transcript state found');
  expect(() => processor.getLowConfidenceSegments('s')).toThrow('No transcript state found');
  expect(() => processor.onPartialResult('s', jest.fn())).toThrow('No transcript state found');
  expect(() => processor.onFinalResult('s', jest.fn())).toThrow('No transcript state found');
});
