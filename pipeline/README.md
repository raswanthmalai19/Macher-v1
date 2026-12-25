# Deployment tools

Scripts the GitHub workflows use to deploy MACHER and check it afterwards.

| Folder | What's there |
| --- | --- |
| `config/` | loads `config/<environment>.json` and checks it against the schema |
| `secrets/` | reads secrets and keeps them out of the logs |
| `deploy/` | CDK deploys, blue-green switch, rollback, migrations, drift checks, Android builds |
| `test/` | runs the test suites and the smoke tests |
| `notify/` | Slack and email messages |
| `cost/` | compares AWS spending with a limit |
| `docs/` | builds the API docs and changelog |

## Workflows

- **`ci.yml`** and **`call-protection.yml`** run on every push: tests, lint, types, the Lambda build and the Android build.
- **`cd.yml`** deploys, and only starts by hand. Dev goes first, then staging, then production, and it stops at the one you pick.
- **`drift-detection.yml`** checks each day whether the deployed stack still matches the code.

Deploying needs `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` in the repository secrets. Signed Android builds also need `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`. `SLACK_WEBHOOK`, `ALERT_EMAIL` and `SNYK_TOKEN` are optional.

A deploy stops if a config goes over the AWS free tier.
