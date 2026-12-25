# The Android app

Kotlin and Jetpack Compose, Android 8.0 or newer.

Copy `secrets.properties.example` to `secrets.properties` and fill in the backend URL and key. Then open this folder in Android Studio, or build it from the command line:

```bash
gradle :app:assembleDebug
gradle :app:testDebugUnitTest
```

Without `secrets.properties` the app still builds and uses only the checks on the phone.

## Where to look

| Folder in `com/macher/android` | What's there |
| --- | --- |
| `service/` | call detection, listening, `MonitoringManager`, and `ActionPolicy`, which decides when to warn |
| `detection/` | the phrase checks that run on the phone |
| `network/` | the WebSocket client and the parser for the backend's rating |
| `data/` | encrypted Room database, settings, sync with a linked family member |
| `demo/` | scripted calls for showing the app without a real one |
| `ui/` | screens |

The app asks for the microphone, phone state, contacts, call log, SMS and notifications. It listens through the microphone, so a call has to be on speaker. Audio is not saved, only the call record and its rating.
