/**
 * Runs the real connect, audio and disconnect functions together in this process.
 *
 * Only AWS itself is replaced: tables live in memory, and messages to the phone,
 * alerts and events are collected in lists. No AWS account or container is needed.
 */
import { mockClient } from 'aws-sdk-client-mock';
import { ApiGatewayManagementApiClient, PostToConnectionCommand } from '@aws-sdk/client-apigatewaymanagementapi';
import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { PublishCommand, SNSClient } from '@aws-sdk/client-sns';
import { StartStreamTranscriptionCommand, TranscribeStreamingClient } from '@aws-sdk/client-transcribe-streaming';

export const CONNECTIONS = 'connections';
export const CALLS = 'calls';
export const APP_KEY = 'key-for-tests';

process.env.AWS_REGION = 'us-east-1';
process.env.AWS_XRAY_CONTEXT_MISSING = 'IGNORE_ERROR';
process.env.CONNECTIONS_TABLE_NAME = CONNECTIONS;
process.env.CONNECTION_TABLE_NAME = CONNECTIONS;
process.env.METADATA_TABLE_NAME = CALLS;
process.env.WEBSOCKET_ENDPOINT = 'https://phone.example.com/dev';
process.env.SNS_TOPIC_ARN = 'arn:aws:sns:us-east-1:000000000000:alerts';
process.env.EVENT_BUS_NAME = 'macher-events';

/* eslint-disable @typescript-eslint/no-require-imports -- the functions read process.env as they load */
const connect = require('../../lambda/connect/index').handler;
const audio = require('../../lambda/audio-processor/index').handler;
const disconnect = require('../../lambda/disconnect/index').handler;
/* eslint-enable @typescript-eslint/no-require-imports */

export const aws = {
  tables: mockClient(DynamoDBDocumentClient),
  phone: mockClient(ApiGatewayManagementApiClient),
  model: mockClient(BedrockRuntimeClient),
  events: mockClient(EventBridgeClient),
  secrets: mockClient(SecretsManagerClient),
  settings: mockClient(SSMClient),
  alerts: mockClient(SNSClient),
  transcribe: mockClient(TranscribeStreamingClient),
};

let rows: Array<Record<string, any>> = [];
let logs: string[] = [];

const SORT_KEY: Record<string, [string, string]> = {
  [CONNECTIONS]: ['connectionId', 'connectedAt'],
  [CALLS]: ['callSessionId', 'timestamp'],
};
const sameKey = (table: string, a: any, b: any) => SORT_KEY[table].every((name) => a[name] === b[name]);
const find = (table: string, key: any) => rows.find((row) => row.table === table && sameKey(table, row, key));

export function resetBackend(): void {
  rows = [];
  logs = [];
  Object.values(aws).forEach((client) => client.reset());
  jest.spyOn(console, 'log').mockImplementation((line) => void logs.push(String(line)));

  aws.tables.on(PutCommand).callsFake(({ TableName, Item }) => {
    rows = rows.filter((row) => !(row.table === TableName && sameKey(TableName, row, Item)));
    rows.push({ ...structuredClone(Item), table: TableName });
    return {};
  });
  aws.tables.on(GetCommand).callsFake(({ TableName, Key }) => ({ Item: find(TableName, Key) }));
  aws.tables.on(QueryCommand).callsFake(({ TableName, ExpressionAttributeValues }) => ({
    Items: rows.filter((row) => row.table === TableName && row.connectionId === ExpressionAttributeValues[':cid']),
  }));
  aws.tables.on(UpdateCommand).callsFake(({ TableName, Key, ExpressionAttributeValues }) => {
    Object.assign(find(TableName, Key)!, {
      status: ExpressionAttributeValues[':status'],
      disconnectedAt: ExpressionAttributeValues[':disconnectedAt'],
    });
    return {};
  });
  aws.phone.on(PostToConnectionCommand).resolves({});
  aws.events.on(PutEventsCommand).resolves({});
  aws.alerts.on(PublishCommand).resolves({});
  aws.settings.on(GetParameterCommand).resolves({});
  aws.secrets.on(GetSecretValueCommand).resolves({ SecretString: JSON.stringify({ websocketApiKey: APP_KEY }) });
  modelSays({ riskScore: 0, reasoning: 'An ordinary call' });
  callerSays();
}

/** What the scam model answers from now on. */
export function modelSays(answer: Record<string, unknown>): void {
  const text = JSON.stringify({ confidence: 0.95, evidence: 'sufficient', quote: '', fraudIndicators: [], ...answer });
  const body = new TextEncoder().encode(JSON.stringify({ output: { message: { content: [{ text }] } } }));
  aws.model.on(InvokeModelCommand).resolves({ body } as any);
}

/** What Transcribe hears in the sound: each piece of text, unfinished ones marked with a trailing "...". */
export function callerSays(...pieces: string[]): void {
  aws.transcribe.on(StartStreamTranscriptionCommand).callsFake(async () => ({
    TranscriptResultStream: (async function* () {
      yield { SomethingElse: {} };
      yield { TranscriptEvent: { Transcript: { Results: [{}, { Alternatives: [{}] }] } } };
      for (const piece of pieces) {
        yield { TranscriptEvent: { Transcript: { Results: [{
          IsPartial: piece.endsWith('...'), StartTime: 0, EndTime: 1, LanguageCode: 'en-US',
          Alternatives: [{ Transcript: piece.replace(/\.\.\.$/, ''), Items: [{ Confidence: 0.9 }] }],
        }] } } };
      }
    })(),
  }));
}

/** Sound is written down in the background, after the function has answered. */
export const backgroundWork = () => new Promise((resolve) => setTimeout(resolve, 50));

const envelope = (connectionId: string | undefined, extra = {}) => ({
  requestContext: { connectionId, requestId: 'request-1' },
  isBase64Encoded: false,
  ...extra,
});

export const openCall = (connectionId: string, query: Record<string, string> = { apiKey: APP_KEY }) =>
  connect(envelope(connectionId, { queryStringParameters: query }));
export const endCall = (connectionId: string) => disconnect(envelope(connectionId));
export const sendRaw = (connectionId: string, body?: string) => audio(envelope(connectionId, { body }));

let sequence = 0;
export const sendSpeech = (connectionId: string, callSessionId: string, text: string, isFinal = true) =>
  sendRaw(connectionId, JSON.stringify({
    action: 'transcript', callSessionId, timestamp: Date.now(), text, isFinal, sequenceNumber: ++sequence,
  }));
export const sendAudio = (connectionId: string, callSessionId: string, over: Record<string, unknown> = {}) =>
  sendRaw(connectionId, JSON.stringify({
    action: 'audio', callSessionId, timestamp: Date.now(), sequenceNumber: ++sequence,
    audioData: Buffer.alloc(16000).toString('base64'), ...over,
  }));

export const stored = (table: string) => rows.filter((row) => row.table === table);
/** Everything ever saved, including records that a later one replaced. */
export const everySave = (): any[] => aws.tables.commandCalls(PutCommand).map((call) => call.args[0].input.Item);
export const written = () => logs;
export const sentToPhone = (connectionId: string): any[] =>
  aws.phone.commandCalls(PostToConnectionCommand)
    .map((call) => call.args[0].input)
    .filter((input) => input.ConnectionId === connectionId)
    .map((input) => JSON.parse(Buffer.from(input.Data as Uint8Array).toString()));
export const alerts = (): any[] =>
  aws.alerts.commandCalls(PublishCommand).map((call) => JSON.parse(call.args[0].input.Message!));
export const events = (): any[] =>
  aws.events.commandCalls(PutEventsCommand).flatMap((call) => call.args[0].input.Entries!)
    .map((entry) => ({ ...entry, Detail: JSON.parse(entry.Detail!) }));
