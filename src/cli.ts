#!/usr/bin/env node
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { runDemoPipeline } from "./pipeline/runner.js";
import { startReviewServer } from "./server/reviewServer.js";

const SAMPLE_YAML = `name: my-app-demo
title: My Web App Walkthrough
baseUrl: http://127.0.0.1:4173
audioMode: silent # "silent" (fast headless) or "tab-audio" (captures app audio + auto-ducking)
viewport:
  width: 1280
  height: 720
cursorHighlight: true
tts:
  provider: gemini # "gemini" (API) or "file" (pre-recorded audioFile per scene)
  model: gemini-2.5-flash-preview-tts
  voice: Kore
  stylePrompt: 차분하고 명확한 IT 제품 소개 톤으로 자연스럽게 읽어주세요.
pronunciations:
  PDF: 피디에프
scenes:
  - id: intro
    title: 첫 화면 소개
    narration: 지금 보시는 화면은 로컬에서 실제로 실행 중인 웹앱입니다.
    actions:
      - type: goto
        url: /
      - type: wait
        ms: 800
`;

function parseFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function parseMultiFlag(args: string[], flag: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && i + 1 < args.length) {
      values.push(args[i + 1]);
    }
  }
  return values;
}

function printHelp(): void {
  console.log(`live-demo-cut — Record real web apps with narration & partial scene re-renders

Usage:
  live-demo-cut init [file.yaml]
  live-demo-cut run <scenario.yaml> [--out <dir>] [--audio-mode silent|tab-audio] [--scene <id>]
  live-demo-cut review <scenario.yaml> [--out <dir>] [--port <port>]
`);
}

async function main(): Promise<void> {
  const [, , command, ...rest] = process.argv;

  if (!command || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  if (command === "init") {
    const target = path.resolve(rest[0] ?? "demo.yaml");
    if (fs.existsSync(target)) {
      throw new Error(`File already exists: ${target}`);
    }
    fs.writeFileSync(target, SAMPLE_YAML, "utf8");
    console.log(`Created starter scenario at ${target}`);
    return;
  }

  if (command === "run") {
    const scenarioPath = rest[0];
    if (!scenarioPath) {
      throw new Error("Missing <scenario.yaml>. Example: live-demo-cut run demo.yaml");
    }
    const outDir = parseFlag(rest, "--out") ?? ".demo-output";
    const audioModeRaw = parseFlag(rest, "--audio-mode");
    if (
      audioModeRaw !== undefined &&
      audioModeRaw !== "silent" &&
      audioModeRaw !== "tab-audio"
    ) {
      throw new Error(`Invalid --audio-mode "${audioModeRaw}". Expected "silent" or "tab-audio".`);
    }
    const audioModeOverride = audioModeRaw;
    const forceScenes = parseMultiFlag(rest, "--scene");

    await runDemoPipeline({
      scenarioPath,
      outputDir: outDir,
      audioModeOverride,
      forceScenes,
    });
    return;
  }

  if (command === "review") {
    const scenarioPath = rest[0];
    if (!scenarioPath) {
      throw new Error("Missing <scenario.yaml>. Example: live-demo-cut review demo.yaml");
    }
    const outDir = parseFlag(rest, "--out") ?? ".demo-output";
    const portRaw = parseFlag(rest, "--port") ?? "4310";
    const port = Number(portRaw);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error(`Invalid --port "${portRaw}". Expected an integer between 0 and 65535.`);
    }
    await startReviewServer({ scenarioPath, outputDir: outDir, port });
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[error] ${message}`);
  process.exit(1);
});
