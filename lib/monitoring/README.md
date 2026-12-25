# Monitoring

Helpers the Lambda functions and the CDK stack use to log, measure and raise alarms.

| File | What it does |
| --- | --- |
| `structured-logger.ts` | writes logs as JSON, one line per event |
| `metric-publisher.ts` | sends custom metrics to CloudWatch and stops at 10, which is what the free tier allows |
| `xray-tracer.ts` | traces a piece of work with X-Ray |
| `percentile-calculator.ts` | P50, P90 and P99 latency |
| `error-tracker.ts`, `security-monitor.ts` | counts errors and failed sign-ins |
| `free-tier-usage-tracker.ts` | how much of the AWS free tier is used up |
| `alarm-manager.ts`, `sns-notification-handler.ts` | creates alarms and writes the alert text |
| `canary-success-tracker.ts` | how often the scheduled health checks pass |
| `log-insights-query-manager.ts` | saved log queries |

```typescript
import { logger } from './lib/monitoring/structured-logger';
import { metricPublisher, MetricUnit } from './lib/monitoring/metric-publisher';

logger.info('Call rated', { component: 'AudioProcessor', duration: 150 });
await metricPublisher.publishMetric('VocalShield/Performance', 'Latency', 150, MetricUnit.Milliseconds);
```

VocalShield is the project's first name. It's still in some metric and stack names, because renaming those would break what's already deployed.

The tests are in `tests/monitoring`, `tests/unit` and `tests/properties`.
