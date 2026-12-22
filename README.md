# MACHER

> Real-Time AI Bodyguard Against Phone Scams

MACHER is an intelligent, privacy-first conversation firewall that helps protect people from voice scams in real time by analyzing what is being said during calls and surfacing risk alerts instantly.

Built for the AWS 10,000 AIdeas Competition.

---

## Read, Watch, and Support MACHER

- AWS Builder Article: https://builder.aws.com/content/3AtSKEZm9cp3o0AbWm71bVjJHXh/macher-a-real-time-ai-bodyguard-against-phone-scams
- Demo Video: https://www.youtube.com/watch?v=3nF1vkQZ5SY
- Medium Blog: https://medium.com/@artistrk/macher-the-real-time-ai-bodyguard-that-lives-in-your-phone-389a1c0836ad

If you believe in this mission, please support MACHER by reading, sharing, and engaging with the article and demo.

---

## What MACHER Does

MACHER focuses on scam prevention based on conversation content, not caller ID alone. That helps detect spoofed numbers, social engineering, and AI-assisted scam scripts.

Core capabilities:
- Real-time transcript-driven risk detection
- Threat level classification (SAFE, CAUTION, DANGER)
- On-device + backend-assisted analysis flow
- SMS to a linked family member when a call is likely a scam
- Raw audio is not stored

**Status:** working prototype. The backend is tested with typed calls. The app builds and its unit tests pass,
but listening to real phone calls still needs testing on real devices. See "Known limits".

---

## How a Rating Becomes a Warning

A wrong warning can hurt too: imagine hanging up on a hospital. So a high risk score alone is never enough.

1. **Proof.** For a DANGER rating the model must quote the caller's exact words. Code checks that the caller
   really said them and that they ask for a code, money, gift cards or device access. "We will never ask for
   your OTP" does not count. (`lambda/audio-processor/evidence.ts`)
2. **Confidence is separate from risk.** The rating carries risk, confidence and evidence as three values.
   Fewer than 8 words is reported as "not enough evidence", not as SAFE.
3. **One decision rule on the phone.** (`ActionPolicy.kt`)

| Rating | What happens |
|---|---|
| DANGER, proven, confidence 0.7 or more | Red warning with a Hang Up button, vibration, SMS to family |
| Suspected but not proven | Yellow "be careful" notice, no SMS |
| Not enough evidence | "Checking", no alert |

MACHER never ends a call by itself. The person decides.

Measured results, including what it still misses: [evaluation/README.md](evaluation/README.md)

---

## High-Level Architecture

1. Android app captures call-side audio and speech signals.
2. Client streams events over API Gateway WebSocket.
3. Lambda audio pipeline processes transcript and audio events.
4. Fraud analysis runs through Bedrock-based logic.
5. Risk outcomes return to mobile and are persisted in DynamoDB.
6. Alerts and telemetry flow to SNS, EventBridge, and CloudWatch.

---

## Tech Stack

Infrastructure:
- AWS CDK (TypeScript)
- AWS Lambda (Node.js 20.x)
- Amazon API Gateway WebSocket
- Amazon DynamoDB
- Amazon EventBridge
- Amazon SNS
- Amazon CloudWatch

AI and Detection:
- Amazon Bedrock integration for fraud reasoning
- Rule-based plus multi-layer risk fusion on mobile
- Transcript-driven fraud indicator analysis

Mobile:
- Android (Kotlin + Jetpack Compose)
- Real-time WebSocket client
- On-device speech recognition and phrase checks, which keep working when the backend is unreachable

---

## Project Structure

```text
MACHER/
├── android/                    # Android app
├── lambda/                     # Lambda services (audio, connect, disconnect, etc.)
├── lib/                        # CDK stack and constructs
├── config/                     # Environment configs
├── evaluation/                 # Labelled calls and measured results
├── tests/                      # Unit, integration, property tests
├── scripts/                    # Deployment and setup scripts
└── README.md
```

---

## Environments

- dev
- staging
- production

Environment-specific config is maintained under config and lib/config.

---

## Quick Start

Prerequisites:
- Node.js 20+
- npm 9+
- AWS CLI v2 configured
- AWS CDK v2

Install:

```bash
npm install
npm run build
```

Deploy (example):

```bash
cdk bootstrap
cdk deploy -c environment=dev
```

Android app: copy `android/secrets.properties.example` to `android/secrets.properties`, fill in your backend URL
and key, then open `android/` in Android Studio. Without that file the app uses on-device checks only.

Run the tests for call analysis and the app:

```bash
cd lambda/audio-processor && npm ci && npx jest
```

```bash
cd android && gradle :app:testDebugUnitTest
```

The older infrastructure tests under `tests/` are partly out of date and many of them fail.

---

## Known Limits

- Android does not give apps the other side of a call. MACHER listens through the microphone, so the call must be
  on speakerphone, and some phones block even that.
- MACHER must be open or in the background when the call starts.
- During a call the warning first appears as a notification. The full-screen warning is inside the app.
- English only for now.
- The on-device checks alone are much weaker than the backend.

---

## Support

You can support MACHER by:
- Sharing the AWS Builder article
- Watching and sharing the demo video
- Reading and sharing the Medium engineering story
- Opening issues and PRs with feedback and improvements

Links:
- https://builder.aws.com/content/3AtSKEZm9cp3o0AbWm71bVjJHXh/macher-a-real-time-ai-bodyguard-against-phone-scams
- https://www.youtube.com/watch?v=3nF1vkQZ5SY
- https://medium.com/@artistrk/macher-the-real-time-ai-bodyguard-that-lives-in-your-phone-389a1c0836ad

---

## Author

Raswanth Malaisamy
- GitHub: https://github.com/raswanthmalai19

---

## License

MIT
