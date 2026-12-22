import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { mockClient } from 'aws-sdk-client-mock';
import { analyzeTranscriptWithClaude } from './bedrock-direct';

const bedrock = mockClient(BedrockRuntimeClient);
const reply = (text: string) =>
  ({ body: new TextEncoder().encode(JSON.stringify({ output: { message: { content: [{ text }] } } })) }) as any;
const rating = (over = {}) =>
  JSON.stringify({ riskScore: 90, threatLevel: 'DANGER', confidence: 0.95, evidence: 'sufficient', quote: '', fraudIndicators: [], reasoning: 'x', ...over });

const cardScam = 'Your account will be locked. Please give me the long number on your card and the three digits on the back.';
const cardQuote = 'give me the long number on your card and the three digits on the back';

beforeEach(() => {
  bedrock.reset();
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

test('too little speech is reported without calling the model', async () => {
  const r = await analyzeTranscriptWithClaude('Hello, am I speaking', 's');
  expect(r).toMatchObject({ threatLevel: 'SAFE', confidence: 0, evidence: 'insufficient' });
  expect(bedrock.commandCalls(InvokeModelCommand)).toHaveLength(0);
});

test('a request the word rules miss is settled by the second question', async () => {
  bedrock.on(InvokeModelCommand).resolvesOnce(reply(rating({ quote: cardQuote }))).resolvesOnce(reply('{"request": "TELL_SECRET"}'));
  const r = await analyzeTranscriptWithClaude(cardScam, 's');
  expect(r).toMatchObject({ riskScore: 90, threatLevel: 'DANGER', evidence: 'sufficient' });
});

test('the rating is unproven when the second question says no', async () => {
  bedrock.on(InvokeModelCommand).resolvesOnce(reply(rating({ quote: cardQuote }))).resolvesOnce(reply('{"request": "OTHER"}'));
  const r = await analyzeTranscriptWithClaude(cardScam, 's');
  expect(r).toMatchObject({ threatLevel: 'CAUTION', confidence: 0.4, evidence: 'unproven' });
});

test('an invented quote is rejected without a second question', async () => {
  bedrock.on(InvokeModelCommand).resolves(reply(rating({ quote: 'share your OTP with me right now' })));
  const r = await analyzeTranscriptWithClaude(cardScam, 's');
  expect(r.evidence).toBe('unproven');
  expect(bedrock.commandCalls(InvokeModelCommand)).toHaveLength(1);
});

test('an unreadable reply is retried once', async () => {
  bedrock.on(InvokeModelCommand).resolvesOnce(reply('Sorry, I cannot')).resolvesOnce(reply(rating({ riskScore: 0 })));
  expect((await analyzeTranscriptWithClaude(cardScam, 's')).evidence).toBe('sufficient');
});

test('a failing model never produces an actionable rating', async () => {
  bedrock.on(InvokeModelCommand).rejects(new Error('down'));
  expect(await analyzeTranscriptWithClaude(cardScam, 's')).toMatchObject({ confidence: 0, evidence: 'insufficient' });
});

test('what the caller said is never written to the logs', async () => {
  bedrock.on(InvokeModelCommand).resolvesOnce(reply(rating({ quote: cardQuote }))).resolvesOnce(reply('{"request": "TELL_SECRET"}'));
  await analyzeTranscriptWithClaude(cardScam, 's');
  expect((console.log as jest.Mock).mock.calls.flat().join(' ')).not.toContain('three digits');
});
