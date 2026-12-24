/**
 * Who may read secrets and settings, and who gets the alert emails.
 */
import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import * as iam from 'aws-cdk-lib/aws-iam';
import { CloudWatchClient, DeleteAlarmsCommand } from '@aws-sdk/client-cloudwatch';
import { mockClient } from 'aws-sdk-client-mock';
import { getConfig } from '../../lib/config';
import { MonitoringSnsTopicsConstruct } from '../../lib/constructs/monitoring-sns-topics';
import { ParameterStoreConstruct } from '../../lib/constructs/parameter-store';
import { SecretsManagerConstruct } from '../../lib/constructs/secrets-manager';
import { AlarmManager } from '../../lib/monitoring/alarm-manager';

const newStack = () => new cdk.Stack(new cdk.App(), 'TestStack');
const newRole = (stack: cdk.Stack) =>
  new iam.Role(stack, 'Reader', { assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com') });
const statements = (stack: cdk.Stack): any[] =>
  Object.values(Template.fromStack(stack).findResources('AWS::IAM::Policy'))
    .flatMap((policy: any) => policy.Properties.PolicyDocument.Statement);

test('a function that may read the API keys may not read the other secret', () => {
  const stack = newStack();
  new SecretsManagerConstruct(stack, 'Secrets', { environment: 'dev' }).grantApiKeysRead(newRole(stack));
  const [statement, ...rest] = statements(stack);
  expect(rest).toEqual([]);
  expect(statement.Action).toEqual(['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret']);
  expect(JSON.stringify(statement.Resource)).toMatch(/ApiKeys/i);
});

test('reading both secrets has to be asked for', () => {
  const stack = newStack();
  expect(new SecretsManagerConstruct(stack, 'Secrets', { environment: 'dev' }).grantAllSecretsRead(newRole(stack))).toHaveLength(2);
  expect(new Set(statements(stack).map((statement) => JSON.stringify(statement.Resource))).size).toBe(2);
});

test('settings can be read, never changed, and only the ones made here', () => {
  const stack = newStack();
  new ParameterStoreConstruct(stack, 'Settings', { environment: 'dev' }).grantRead(newRole(stack));
  const [statement] = statements(stack);
  expect(statement.Action).toEqual(['ssm:GetParameter', 'ssm:GetParameters']);
  expect(JSON.stringify(statement.Resource)).not.toContain('"*"');
});

test('each alert level emails its own people', () => {
  const stack = newStack();
  new MonitoringSnsTopicsConstruct(stack, 'Alerts', {
    config: getConfig('dev'),
    enableSlackNotifications: false,
    emailSubscriptions: { critical: ['a@example.com', 'b@example.com'], warning: ['c@example.com'], info: ['d@example.com'] },
  });
  const template = Template.fromStack(stack);
  const topicOf = (Endpoint: string) => {
    const found = Object.values(template.findResources('AWS::SNS::Subscription', { Properties: { Endpoint, Protocol: 'email' } }));
    expect(found).toHaveLength(1);
    return (found[0] as any).Properties.TopicArn.Ref;
  };
  expect(topicOf('a@example.com')).toBe(topicOf('b@example.com'));
  expect(new Set(['a', 'c', 'd'].map((name) => topicOf(`${name}@example.com`))).size).toBe(3);
  template.hasResourceProperties('AWS::SNS::Topic', { TopicName: Match.stringLikeRegexp('Critical') });
});

test('an alarm is deleted by name, and a refusal is passed on', async () => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  const cloudwatch = mockClient(CloudWatchClient);
  cloudwatch.on(DeleteAlarmsCommand).resolvesOnce({}).rejects(new Error('no access'));
  const alarms = new AlarmManager();
  await alarms.deleteAlarm('old-alarm');
  expect(cloudwatch.commandCalls(DeleteAlarmsCommand)[0].args[0].input).toEqual({ AlarmNames: ['old-alarm'] });
  await expect(alarms.deleteAlarm('old-alarm')).rejects.toThrow('no access');
  jest.restoreAllMocks();
});
