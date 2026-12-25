# Transcription service

Streams call audio to Amazon Transcribe and returns text. The main stack doesn't deploy it. The app turns speech into text on the phone instead, so this is here for the server side version.

It takes 16 kHz, 16 bit, mono PCM and can tell English, Spanish and Mandarin apart.

| File | What it does |
| --- | --- |
| `index.ts` | the Lambda handler and its three endpoints |
| `transcription-service-manager.ts` | starts, runs and ends a session |
| `websocket-connection-pool.ts` | connections to Transcribe, with retries and a heartbeat |
| `audio-stream-handler.ts` | checks and buffers audio in 100 ms pieces |
| `transcript-processor.ts` | puts partial and final results in order |

## Endpoints

- `POST /transcription/start` with a `sessionId`, `callId`, `audioFormat` and `languageOptions`
- `POST /transcription/audio` with the `sessionId` and an `audioChunk` (base64 PCM, timestamp, sequence number)
- `POST /transcription/end` with the `sessionId`, which returns the full text and some counts

Audio stays in memory and is dropped once it's transcribed.

Run its tests from the top folder with `npx jest lambda/transcription-service`.
