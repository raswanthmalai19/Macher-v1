# Slack alerts

Posts CloudWatch alarms to a Slack channel. SNS calls this function, and it turns the alarm into a message with the state, the metric, the threshold and a link to CloudWatch.

The webhook address comes from Secrets Manager, from the secret named in `SLACK_WEBHOOK_SECRET_NAME` (`macher/slack-webhook-url` by default). The secret can be the plain address, or JSON with a `url` or `webhookUrl` field.

The colour follows the alarm's name:

| Name contains | Colour |
| --- | --- |
| `critical`, `5xx`, `error`, `security`, `bruteforce` | red |
| `warning`, `throttle`, `latency`, `freetier` | yellow |
| anything else | blue |
| any alarm that went back to OK | green |

It tries to post 3 times, waiting longer each time. After that the event goes to the dead letter queue.

The CDK stack deploys it (`lib/constructs/slack-webhook-lambda.ts`). To test it, run `npx jest lambda/slack-webhook` from the top folder.
