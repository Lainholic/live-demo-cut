# live-demo-cut

Record real, running web apps with Playwright, optionally capture the browser tab's own audio (WebAudio / HTML5 SFX & BGM), generate narration with **Gemini TTS** (or bring your own audio files), and re-render **only changed scenes** with FFmpeg.

## Features

- **Real App Recording**: Drives your actual local or staged web app with Playwright and an optional cursor click-ripple highlight.
- **Two Audio Modes**:
  - `silent`: Fast headless video recording + narration track.
  - `tab-audio`: Captures **both** the target browser tab's video and its own audio (isolated from OS notifications) and mixes narration using FFmpeg `sidechaincompress` auto-ducking.
- **Flexible TTS (BYOK, Local Server, or Bring-Your-Own-Audio)**:
  - `gemini`: Uses the official `@google/genai` SDK (`gemini-2.5-flash-preview-tts`) with custom pronunciation dictionaries and tone prompts.
  - `openai-compat`: Calls any OpenAI-compatible `POST /v1/audio/speech` server (such as a locally running VoiceStudio server at `http://127.0.0.1:3900`, OpenAI TTS, or Kokoro-FastAPI). *Note: When using third-party local TTS models for commercial videos, verify the specific model weight license (e.g., Apache-2.0 / OpenRAIL-M vs. CC-BY-NC).*
  - `file`: Supply pre-recorded or web-generated WAV/MP3 files per scene with zero API cost.
- **Scene-Level Caching & Partial Re-Renders**: Hashes each scene's video actions and narration separately so unchanged scenes are reused automatically.
- **Local Web Review Workspace**: Compare takes, preview individual scene clips, download MP4/SRT/Markdown transcripts, and re-record a single scene with one click.

## Prerequisites

- **Node.js** 20+
- **FFmpeg** (7.0+ with `libx264` encoder recommended for `tab-audio` auto-ducking) & **FFprobe** installed on your system `PATH` (not bundled in this repository)
- **Playwright Chromium**: `npx playwright install chromium`

## Quick Start

```bash
npm install
npx playwright install chromium
cp .env.example .env
# Add GEMINI_API_KEY in .env (only required when tts.provider is "gemini")

# 1. Start your target web app (e.g. on http://127.0.0.1:4173)
# 2. Create a starter scenario
npx tsx src/cli.ts init demo.yaml

# 3. Run recording + TTS + FFmpeg composition
npx tsx src/cli.ts run demo.yaml --out .demo-output

# 4. Re-record a single scene only
npx tsx src/cli.ts run demo.yaml --out .demo-output --scene intro

# 5. Open the local Review Workspace
npx tsx src/cli.ts review demo.yaml --out .demo-output --port 4310
```

## Scenario Format (`demo.yaml`)

```yaml
name: my-app-demo
title: My App Walkthrough
baseUrl: http://127.0.0.1:4173
audioMode: tab-audio # "silent" | "tab-audio"
viewport:
  width: 1280
  height: 720
cursorHighlight: true
tts:
  provider: gemini # "gemini" | "openai-compat" | "file"
  model: gemini-2.5-flash-preview-tts
  voice: Kore
  stylePrompt: Speak in a calm, clear product walkthrough tone.
pronunciations:
  PDF: P D F
scenes:
  - id: intro
    title: Dashboard Overview
    narration: Here is the live dashboard running locally.
    actions:
      - type: goto
        url: /
      - type: wait
        ms: 800
```

## License

MIT License — see [LICENSE](./LICENSE).
