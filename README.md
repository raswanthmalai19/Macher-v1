# MACHER

MACHER is an Android app that listens to a phone call on speaker and warns you when it sounds like a scam. It goes by what the caller says, because a scammer's number can look perfectly normal.

Built for the AWS 10,000 AIdeas competition.

[Demo video](https://www.youtube.com/watch?v=3nF1vkQZ5SY) · [Article on AWS Builder](https://builder.aws.com/content/3AtSKEZm9cp3o0AbWm71bVjJHXh/macher-a-real-time-ai-bodyguard-against-phone-scams) · [How it was built, on Medium](https://medium.com/@artistrk/macher-the-real-time-ai-bodyguard-that-lives-in-your-phone-389a1c0836ad)

It's a working prototype. The backend has been tested with typed calls, and the app builds and passes its tests. Listening to real phone calls still needs testing on real devices.

## When it warns you

A wrong warning can hurt too. Imagine hanging up on a hospital. So a high risk score is never enough on its own.

1. **It needs proof.** To rate a call DANGER, the model has to quote the caller's exact words. Plain code then checks that the caller really said them, and that they ask for a code, money, gift cards or access to your device. "We will never ask for your OTP" doesn't count. This lives in `lambda/audio-processor/evidence.ts`.
2. **Not knowing is its own answer.** Risk, confidence and evidence are three separate values. A call with fewer than 8 words is "not enough evidence", never "safe".
3. **One rule on the phone decides.** It's in `ActionPolicy.kt`:

| Rating | What you see |
| --- | --- |
| DANGER, proven, confidence 0.7 or more | red warning with a Hang Up button, vibration, SMS to a family member you linked |
| Suspected but not proven | yellow "be careful" notice, no SMS |
| Not enough evidence | "Checking", no alert |

MACHER never hangs up for you. Raw audio isn't stored.

In the last test on typed scripts, no genuine call got a red warning in 30 runs, but 8 of 30 scam runs were missed. All the numbers, including the bad ones, are in [evaluation/README.md](evaluation/README.md).

## How it works

The app turns speech into text and sends it over a WebSocket to a Lambda function on AWS. The function keeps the call so far, asks a model on Amazon Bedrock to rate it, checks the proof, and sends the rating back. If the backend can't be reached, simpler phrase checks on the phone keep running.

The app is Kotlin and Jetpack Compose. The backend is TypeScript on Lambda, API Gateway, DynamoDB, SNS and EventBridge, set up with AWS CDK.

## Run it

For the app, copy `android/secrets.properties.example` to `android/secrets.properties`, fill in your backend URL and key, and open `android/` in Android Studio. Without that file the app only uses the checks on the phone.

For the backend you need Node.js 20, the AWS CLI with your account set up, and CDK v2:

```bash
npm install
npm run build
npx cdk bootstrap
npx cdk deploy -c environment=dev
```

### Changing the keys

Two private keys belong to MACHER: the one the app uses to reach the backend, and the one that signs release builds. Neither is in this repo. To replace them:

```bash
node scripts/replace-keys.mjs signing     # new key for release builds
node scripts/replace-keys.mjs backend     # new key for the live dev backend
```

The new keys are never printed. They go into `android/secrets.properties`, and the backend one also goes into AWS Secrets Manager. The second command changes the live backend, so it asks first. After it, apps built with the old key only use the checks on the phone until you rebuild and reinstall them.

Back up `secrets.properties` and the new `.keystore` file somewhere private.

## Tests

```bash
npm test                                             # infrastructure, pipeline and Lambda functions
cd lambda/audio-processor && npm ci && npx jest      # call analysis
cd android && gradle :app:testDebugUnitTest          # the app
```

GitHub runs all of these on every push.

## What it can't do yet

- Android doesn't give apps the other side of a call. MACHER listens through the microphone, so the call has to be on speaker, and some phones block even that.
- The app has to be open or in the background when the call starts.
- During a call the warning first shows up as a notification. The full screen warning is inside the app.
- English only.
- The checks on the phone alone are much weaker than the backend. On the same scripts they catch 14 of 42 scams.

## Where things are

```
android/          the app
lambda/           backend functions; audio-processor is the one that rates calls
lib/              AWS CDK stack
evaluation/       labelled call scripts and results
knowledge-base/   notes on common scams, for the optional Bedrock knowledge base
pipeline/         deployment tools
scripts/          setup scripts
tests/            infrastructure and pipeline tests
```

MIT licence.
