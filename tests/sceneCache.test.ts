import { describe, it, expect } from "vitest";
import {
  computeSceneHashes,
  diffScenePlans,
  type SceneCacheManifest,
} from "../src/cache/sceneCache.js";
import type { DemoScenario } from "../src/schema/scenario.js";

const baseScenario: DemoScenario = {
  name: "cache-test",
  title: "Cache Test",
  baseUrl: "http://127.0.0.1:4173",
  audioMode: "silent",
  viewport: { width: 1280, height: 720 },
  cursorHighlight: true,
  tts: {
    provider: "gemini",
    model: "gemini-2.5-flash-preview-tts",
    voice: "Kore",
    stylePrompt: "차분한 톤",
  },
  pronunciations: { PDF: "피디에프" },
  scenes: [
    {
      id: "s1",
      title: "홈",
      narration: "홈 화면입니다.",
      actions: [{ type: "goto", url: "/" }],
    },
    {
      id: "s2",
      title: "내보내기",
      narration: "PDF로 내보냅니다.",
      actions: [{ type: "click", selector: "#export" }],
    },
  ],
};

describe("scene cache and partial re-render diffing", () => {
  it("reuses unchanged scenes and only regenerates audio when narration changes", () => {
    const initialHashes = computeSceneHashes(baseScenario);
    const manifest: SceneCacheManifest = {
      project: baseScenario.name,
      updatedAt: "2026-12-19T00:00:00.000Z",
      scenes: {
        s1: {
          videoHash: initialHashes.s1.videoHash,
          audioHash: initialHashes.s1.audioHash,
          videoPath: "scenes/s1/video.webm",
          audioPath: "scenes/s1/narration.wav",
          composedPath: "scenes/s1/composed.mp4",
          durationSec: 3.2,
        },
        s2: {
          videoHash: initialHashes.s2.videoHash,
          audioHash: initialHashes.s2.audioHash,
          videoPath: "scenes/s2/video.webm",
          audioPath: "scenes/s2/narration.wav",
          composedPath: "scenes/s2/composed.mp4",
          durationSec: 4.1,
        },
      },
      takes: [],
    };

    const modified: DemoScenario = {
      ...baseScenario,
      scenes: [
        baseScenario.scenes[0],
        {
          ...baseScenario.scenes[1],
          narration: "수정된 대본입니다. PDF로 바로 저장합니다.",
        },
      ],
    };

    const plan = diffScenePlans(modified, manifest, () => true);
    expect(plan).toEqual([
      { id: "s1", needsVideo: false, needsAudio: false, needsCompose: false },
      { id: "s2", needsVideo: false, needsAudio: true, needsCompose: true },
    ]);
  });

  it("re-records video when an action changes on a scene", () => {
    const initialHashes = computeSceneHashes(baseScenario);
    const manifest: SceneCacheManifest = {
      project: baseScenario.name,
      updatedAt: "2026-12-19T00:00:00.000Z",
      scenes: {
        s1: {
          videoHash: initialHashes.s1.videoHash,
          audioHash: initialHashes.s1.audioHash,
          videoPath: "scenes/s1/video.webm",
          audioPath: "scenes/s1/narration.wav",
          composedPath: "scenes/s1/composed.mp4",
          durationSec: 3.2,
        },
        s2: {
          videoHash: initialHashes.s2.videoHash,
          audioHash: initialHashes.s2.audioHash,
          videoPath: "scenes/s2/video.webm",
          audioPath: "scenes/s2/narration.wav",
          composedPath: "scenes/s2/composed.mp4",
          durationSec: 4.1,
        },
      },
      takes: [],
    };

    const modified: DemoScenario = {
      ...baseScenario,
      scenes: [
        baseScenario.scenes[0],
        {
          ...baseScenario.scenes[1],
          actions: [
            { type: "click", selector: "#export" },
            { type: "click", selector: "#pdf-option" },
          ],
        },
      ],
    };

    const plan = diffScenePlans(modified, manifest, () => true);
    expect(plan[0]).toEqual({
      id: "s1",
      needsVideo: false,
      needsAudio: false,
      needsCompose: false,
    });
    expect(plan[1]).toEqual({
      id: "s2",
      needsVideo: true,
      needsAudio: false,
      needsCompose: true,
    });
  });
});
