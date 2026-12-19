import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  applyPronunciationMap,
  type DemoScenario,
} from "../schema/scenario.js";

export interface SceneHashes {
  videoHash: string;
  audioHash: string;
}

export interface SceneCacheEntry {
  videoHash: string;
  audioHash: string;
  videoPath: string;
  audioPath: string;
  composedPath: string;
  durationSec: number;
  hasAppAudio?: boolean;
}

export interface TakeRecord {
  takeId: string;
  createdAt: string;
  audioMode: "silent" | "tab-audio";
  finalVideoPath: string;
  srtPath: string;
  transcriptPath: string;
  sceneIds: string[];
  reusedScenes: string[];
  updatedScenes: string[];
}

export interface SceneCacheManifest {
  project: string;
  updatedAt: string;
  scenes: Record<string, SceneCacheEntry>;
  takes: TakeRecord[];
}

export interface SceneExecutionPlan {
  id: string;
  needsVideo: boolean;
  needsAudio: boolean;
  needsCompose: boolean;
}

function sha256(data: unknown): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(data))
    .digest("hex")
    .slice(0, 16);
}

export function computeSceneHashes(
  scenario: DemoScenario,
  scenarioDir?: string
): Record<string, SceneHashes> {
  const result: Record<string, SceneHashes> = {};

  for (const scene of scenario.scenes) {
    const videoHash = sha256({
      baseUrl: scenario.baseUrl,
      viewport: scenario.viewport,
      audioMode: scenario.audioMode,
      cursorHighlight: scenario.cursorHighlight,
      actions: scene.actions,
    });

    const spokenText = applyPronunciationMap(
      scene.narration,
      scenario.pronunciations
    );

    const effectiveBaseUrl =
      scenario.tts.provider === "openai-compat"
        ? process.env.OPENAI_COMPAT_TTS_BASE_URL || scenario.tts.baseUrl
        : scenario.tts.baseUrl;
    const effectiveModel =
      scenario.tts.provider === "gemini"
        ? process.env.GEMINI_TTS_MODEL || scenario.tts.model
        : scenario.tts.model;
    const effectiveVoice =
      scenario.tts.provider === "gemini"
        ? process.env.GEMINI_TTS_VOICE || scenario.tts.voice
        : scenario.tts.voice;

    let audioFileContentHash: string | null = null;
    if (scene.audioFile && scenarioDir) {
      const resolvedAudio = path.resolve(scenarioDir, scene.audioFile);
      if (fs.existsSync(resolvedAudio) && fs.statSync(resolvedAudio).isFile()) {
        audioFileContentHash = crypto
          .createHash("sha256")
          .update(fs.readFileSync(resolvedAudio))
          .digest("hex")
          .slice(0, 16);
      }
    }

    const audioHash = sha256({
      provider: scenario.tts.provider,
      baseUrl: effectiveBaseUrl,
      model: effectiveModel,
      voice: effectiveVoice,
      stylePrompt: scenario.tts.stylePrompt,
      spokenText,
      audioFile: scene.audioFile ?? null,
      audioFileContentHash,
    });

    result[scene.id] = { videoHash, audioHash };
  }

  return result;
}

export function diffScenePlans(
  scenario: DemoScenario,
  manifest: SceneCacheManifest | null,
  fileExists: (relPath: string) => boolean,
  forceSceneIds?: Set<string>,
  scenarioDir?: string
): SceneExecutionPlan[] {
  const hashes = computeSceneHashes(scenario, scenarioDir);

  return scenario.scenes.map((scene) => {
    const forced = forceSceneIds?.has(scene.id) ?? false;
    const prev = manifest?.scenes[scene.id];
    const current = hashes[scene.id];

    const hasValidVideo =
      !forced &&
      prev != null &&
      prev.videoHash === current.videoHash &&
      fileExists(prev.videoPath);

    const hasValidAudio =
      !forced &&
      prev != null &&
      prev.audioHash === current.audioHash &&
      fileExists(prev.audioPath);

    const hasValidComposed =
      hasValidVideo &&
      hasValidAudio &&
      prev != null &&
      fileExists(prev.composedPath);

    return {
      id: scene.id,
      needsVideo: !hasValidVideo,
      needsAudio: !hasValidAudio,
      needsCompose: !hasValidComposed,
    };
  });
}

export function loadManifest(outputDir: string): SceneCacheManifest | null {
  const manifestPath = path.join(outputDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    return null;
  }
  const raw = fs.readFileSync(manifestPath, "utf8");
  return JSON.parse(raw) as SceneCacheManifest;
}

export function saveManifest(
  outputDir: string,
  manifest: SceneCacheManifest
): void {
  fs.mkdirSync(outputDir, { recursive: true });
  const manifestPath = path.join(outputDir, "manifest.json");
  const tmpPath = path.join(outputDir, `manifest.${process.pid}.tmp`);
  fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2), "utf8");
  fs.renameSync(tmpPath, manifestPath);
}

export function nextTakeId(manifest: SceneCacheManifest | null): string {
  const count = manifest?.takes.length ?? 0;
  return `take-${String(count + 1).padStart(3, "0")}`;
}
