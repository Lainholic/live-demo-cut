import fs from "node:fs";
import path from "node:path";
import {
  computeSceneHashes,
  diffScenePlans,
  loadManifest,
  nextTakeId,
  saveManifest,
  type SceneCacheEntry,
  type SceneCacheManifest,
  type TakeRecord,
} from "../cache/sceneCache.js";
import {
  composeSceneClip,
  concatSceneClips,
  generateSrt,
  generateTranscriptMarkdown,
  probeMedia,
  type SubtitleEntry,
} from "../composer/ffmpegComposer.js";
import { recordSceneSilent } from "../recorder/playwrightRecorder.js";
import { recordSceneWithTabAudio } from "../recorder/tabAudioRecorder.js";
import {
  applyPronunciationMap,
  loadScenarioFile,
  type DemoScenario,
} from "../schema/scenario.js";
import {
  synthesizeFromFile,
  synthesizeWithGeminiTts,
  synthesizeWithOpenAiCompat,
} from "../tts/ttsProvider.js";

export interface RunDemoOptions {
  scenarioPath: string;
  outputDir: string;
  audioModeOverride?: "silent" | "tab-audio";
  forceScenes?: string[];
  onProgress?: (msg: string) => void;
}

export interface RunDemoResult {
  take: TakeRecord;
  outputDir: string;
  manifest: SceneCacheManifest;
}

export async function runDemoPipeline(
  options: RunDemoOptions
): Promise<RunDemoResult> {
  const log = options.onProgress ?? ((msg: string) => console.log(msg));
  const scenarioDir = path.dirname(path.resolve(options.scenarioPath));
  const loaded: DemoScenario = loadScenarioFile(options.scenarioPath);
  const scenario: DemoScenario = options.audioModeOverride
    ? { ...loaded, audioMode: options.audioModeOverride }
    : loaded;

  const outputDir = path.resolve(options.outputDir);
  fs.mkdirSync(outputDir, { recursive: true });

  if (options.forceScenes?.length) {
    const validIds = new Set(scenario.scenes.map((s) => s.id));
    for (const id of options.forceScenes) {
      if (!validIds.has(id)) {
        throw new Error(`Unknown scene id: "${id}"`);
      }
    }
  }

  const prevManifest = loadManifest(outputDir);
  const hashes = computeSceneHashes(scenario, scenarioDir);
  const forceSet = options.forceScenes?.length
    ? new Set(options.forceScenes)
    : undefined;

  const plans = diffScenePlans(
    scenario,
    prevManifest,
    (relPath) => fs.existsSync(path.join(outputDir, relPath)),
    forceSet,
    scenarioDir
  );

  const updatedEntries: Record<string, SceneCacheEntry> = {
    ...(prevManifest?.scenes ?? {}),
  };

  const reusedScenes: string[] = [];
  const updatedScenes: string[] = [];

  for (const plan of plans) {
    const scene = scenario.scenes.find((s) => s.id === plan.id)!;
    const sceneRelDir = path.posix.join("scenes", scene.id);
    const sceneAbsDir = path.join(outputDir, "scenes", scene.id);
    fs.mkdirSync(sceneAbsDir, { recursive: true });

    const videoRel = path.posix.join(sceneRelDir, "video.webm");
    const audioRel = path.posix.join(sceneRelDir, "narration.wav");
    const composedRel = path.posix.join(sceneRelDir, "composed.mp4");

    const videoAbs = path.join(outputDir, videoRel);
    const audioAbs = path.join(outputDir, audioRel);
    const composedAbs = path.join(outputDir, composedRel);

    const prevEntry = updatedEntries[scene.id];
    let hasAppAudio = prevEntry?.hasAppAudio ?? false;

    if (!plan.needsVideo && !plan.needsAudio && !plan.needsCompose) {
      log(`[cache] Reusing scene "${scene.id}" (${scene.title})`);
      reusedScenes.push(scene.id);
      continue;
    }

    updatedScenes.push(scene.id);

    if (plan.needsVideo) {
      log(
        `[record:${scenario.audioMode}] Capturing scene "${scene.id}" (${scene.title})...`
      );
      const rec =
        scenario.audioMode === "tab-audio"
          ? await recordSceneWithTabAudio(scenario, scene, videoAbs)
          : await recordSceneSilent(scenario, scene, videoAbs);
      const videoProbe = await probeMedia(videoAbs);
      hasAppAudio = rec.hasAppAudio && videoProbe.hasAudio;
    } else {
      log(`[cache] Reusing video for scene "${scene.id}"`);
    }

    if (plan.needsAudio) {
      log(`[tts:${scenario.tts.provider}] Generating narration for "${scene.id}"...`);
      if (scenario.tts.provider === "file" || scene.audioFile) {
        if (!scene.audioFile) {
          throw new Error(
            `Scene "${scene.id}" requires "audioFile" when tts.provider is "file".`
          );
        }
        const sourceAudio = path.resolve(scenarioDir, scene.audioFile);
        await synthesizeFromFile(sourceAudio, audioAbs);
      } else if (scenario.tts.provider === "openai-compat") {
        const spokenText = applyPronunciationMap(
          scene.narration,
          scenario.pronunciations
        );
        const envBaseUrl = process.env.OPENAI_COMPAT_TTS_BASE_URL;
        const effectiveBaseUrl = envBaseUrl || scenario.tts.baseUrl;
        const parsedBase = new URL(effectiveBaseUrl);
        const isLoopback =
          parsedBase.hostname === "127.0.0.1" || parsedBase.hostname === "localhost";
        const apiKey =
          isLoopback || envBaseUrl
            ? process.env.OPENAI_COMPAT_TTS_API_KEY
            : undefined;
        await synthesizeWithOpenAiCompat({
          text: spokenText,
          outputPath: audioAbs,
          baseUrl: effectiveBaseUrl,
          model: scenario.tts.model,
          voice: scenario.tts.voice,
          apiKey,
        });
      } else {
        const spokenText = applyPronunciationMap(
          scene.narration,
          scenario.pronunciations
        );
        await synthesizeWithGeminiTts({
          text: spokenText,
          outputPath: audioAbs,
          model: process.env.GEMINI_TTS_MODEL || scenario.tts.model,
          voice: process.env.GEMINI_TTS_VOICE || scenario.tts.voice,
          stylePrompt: scenario.tts.stylePrompt,
        });
      }
    } else {
      log(`[cache] Reusing narration for scene "${scene.id}"`);
    }

    log(
      `[compose] Rendering scene "${scene.id}" (appAudio=${hasAppAudio ? "ducked-mix" : "none"})...`
    );
    const probe = await composeSceneClip({
      videoPath: videoAbs,
      narrationPath: audioAbs,
      outputPath: composedAbs,
      hasAppAudio,
    });

    updatedEntries[scene.id] = {
      videoHash: hashes[scene.id].videoHash,
      audioHash: hashes[scene.id].audioHash,
      videoPath: videoRel,
      audioPath: audioRel,
      composedPath: composedRel,
      durationSec: probe.durationSec,
      hasAppAudio,
    };

    saveManifest(outputDir, {
      project: scenario.name,
      updatedAt: new Date().toISOString(),
      scenes: updatedEntries,
      takes: prevManifest?.takes ?? [],
    });
  }

  const takeId = nextTakeId(prevManifest);
  const takeRelDir = path.posix.join("takes", takeId);
  const takeAbsDir = path.join(outputDir, "takes", takeId);
  fs.mkdirSync(takeAbsDir, { recursive: true });

  const clipPaths = scenario.scenes.map((scene) =>
    path.join(outputDir, updatedEntries[scene.id].composedPath)
  );

  const finalVideoRel = path.posix.join(takeRelDir, "final.mp4");
  const srtRel = path.posix.join(takeRelDir, "subtitles.srt");
  const transcriptRel = path.posix.join(takeRelDir, "transcript.md");

  log(`[concat] Stitching ${clipPaths.length} scene(s) into ${finalVideoRel}...`);
  await concatSceneClips(clipPaths, path.join(outputDir, finalVideoRel));

  let cursorSec = 0;
  const subtitleEntries: SubtitleEntry[] = scenario.scenes.map((scene) => {
    const dur = updatedEntries[scene.id].durationSec;
    const entry: SubtitleEntry = {
      id: scene.id,
      title: scene.title,
      narration: scene.narration,
      startSec: cursorSec,
      endSec: cursorSec + dur,
    };
    cursorSec += dur;
    return entry;
  });

  fs.writeFileSync(
    path.join(outputDir, srtRel),
    generateSrt(subtitleEntries),
    "utf8"
  );
  fs.writeFileSync(
    path.join(outputDir, transcriptRel),
    generateTranscriptMarkdown(scenario.title, subtitleEntries),
    "utf8"
  );

  const take: TakeRecord = {
    takeId,
    createdAt: new Date().toISOString(),
    audioMode: scenario.audioMode,
    finalVideoPath: finalVideoRel,
    srtPath: srtRel,
    transcriptPath: transcriptRel,
    sceneIds: scenario.scenes.map((s) => s.id),
    reusedScenes,
    updatedScenes,
  };

  const nextManifest: SceneCacheManifest = {
    project: scenario.name,
    updatedAt: take.createdAt,
    scenes: updatedEntries,
    takes: [...(prevManifest?.takes ?? []), take],
  };

  saveManifest(outputDir, nextManifest);
  log(`[done] ${takeId} ready -> ${path.join(outputDir, finalVideoRel)}`);

  return {
    take,
    outputDir,
    manifest: nextManifest,
  };
}
