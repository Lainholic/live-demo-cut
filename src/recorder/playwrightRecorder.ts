import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import type { DemoScenario, DemoScene } from "../schema/scenario.js";
import { ensureCursorOverlay, runDemoActions } from "./actions.js";

export interface RecordedSceneResult {
  videoPath: string;
  hasAppAudio: boolean;
}

export async function recordSceneSilent(
  scenario: DemoScenario,
  scene: DemoScene,
  outputVideoPath: string
): Promise<RecordedSceneResult> {
  const tmpDir = path.join(path.dirname(outputVideoPath), ".tmp-video");
  fs.mkdirSync(tmpDir, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  let recordedPath: string | null = null;

  try {
    const context = await browser.newContext({
      viewport: scenario.viewport,
      recordVideo: {
        dir: tmpDir,
        size: scenario.viewport,
      },
    });
    const page = await context.newPage();

    if (scene.actions[0]?.type !== "goto") {
      const res = await page.goto(scenario.baseUrl, { waitUntil: "load" });
      if (res && res.status() >= 400) {
        throw new Error(`Navigation to ${scenario.baseUrl} failed with HTTP ${res.status()}`);
      }
      await page.waitForTimeout(150);
    }
    await ensureCursorOverlay(page, scenario.cursorHighlight);
    await runDemoActions(
      page,
      scenario.baseUrl,
      scene.actions,
      scenario.cursorHighlight
    );
    await page.waitForTimeout(300);

    const video = page.video();
    await context.close();
    if (!video) {
      throw new Error(`Playwright did not produce a video for scene "${scene.id}"`);
    }
    recordedPath = await video.path();

    fs.mkdirSync(path.dirname(outputVideoPath), { recursive: true });
    fs.copyFileSync(recordedPath, outputVideoPath);
  } finally {
    await browser.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return {
    videoPath: outputVideoPath,
    hasAppAudio: false,
  };
}
