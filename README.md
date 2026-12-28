# Spoken English Coach — Android App

A standalone Android APK for practicing workplace and everyday spoken English with:
- **Zero mid-conversation corrections** — stays in character and responds naturally to meaning.
- **Timestamped mistake log with replayable clips** — slices padded `.wav` snippets locally into IndexedDB.
- **Essential-only filtering** — ignores fillers, natural contractions, harmless informalities, minor articles, regional accents (Indian, British, US English), and your custom ignore rules.
- **Repeated pattern tracking & personalized drills** — marks mistakes repeated at 2+ occurrences, auto-masters after 3 clean uses across 2+ sessions, and generates tailored practice roleplays.

## Modes
- **Demo Mode (instant, no API key needed)**: Works immediately upon install so you can try the entire silent coaching flow, mistake log, mastery bars, and personalized drill generator.
- **Live AI Mode (Gemini Direct)**: Open **Settings** inside the app and enter your Gemini API key (free-tier key or claimed Google AI Pro monthly credits from https://aistudio.google.com/app/api-keys). Your key is stored only on your phone and sent directly to Google's Gemini API (`gemini-live-1` for live voice, `gemini-3.8-flash` for audio mistake review).

## Install on Android
1. Download `spoken-english-coach-v1.0.0.apk` from the latest GitHub Release.
2. Tap the downloaded APK on your Android phone.
3. If prompted, allow **Install unknown apps** for your browser/Files app, then tap **Install**.
4. Open **English Coach** and allow **Microphone** permission when starting a live conversation.

## Rebuild from Source
Requires Android SDK (`platforms/android-35`, `build-tools/35.0.0`), JDK 11+, Python 3, `zip`, and `keytool`:

```bash
chmod +x build_apk.sh
./build_apk.sh
```
