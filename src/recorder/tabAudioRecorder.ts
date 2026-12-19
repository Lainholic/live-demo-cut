import crypto from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import type { DemoScenario, DemoScene } from "../schema/scenario.js";
import { ensureCursorOverlay, runDemoActions } from "./actions.js";
import type { RecordedSceneResult } from "./playwrightRecorder.js";

const TARGET_TAB_TITLE = "LDC_CAPTURE_TARGET_TAB";
const MAX_UPLOAD_BYTES = 256 * 1024 * 1024;

function createRecorderHtml(
  width: number,
  height: number,
  uploadToken: string
): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>LDC Tab Recorder</title></head>
<body>
<script>
const UPLOAD_TOKEN = ${JSON.stringify(uploadToken)};
let recorder = null;
let stream = null;
let chunks = [];

window.__startTabCapture = async () => {
  chunks = [];
  stream = await navigator.mediaDevices.getDisplayMedia({
    video: {
      width: { ideal: ${width} },
      height: { ideal: ${height} },
      frameRate: { ideal: 30 }
    },
    audio: true
  });

  const hasAudio = stream.getAudioTracks().length > 0;
  const preferredMime = MediaRecorder.isTypeSupported("video/webm;codecs=vp8,opus")
    ? "video/webm;codecs=vp8,opus"
    : "video/webm";

  recorder = new MediaRecorder(stream, { mimeType: preferredMime });
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };
  recorder.start(200);
  return { hasAudio, mimeType: preferredMime };
};

window.__stopTabCapture = async () => {
  if (!recorder) throw new Error("Recorder was not started");
  const stopped = new Promise((resolve) => {
    recorder.onstop = () => resolve();
  });
  if (recorder.state === "recording") {
    try { recorder.requestData(); } catch {}
    await new Promise((r) => setTimeout(r, 80));
    recorder.stop();
    await stopped;
  }
  stream.getTracks().forEach((t) => t.stop());

  const blob = new Blob(chunks, { type: "video/webm" });
  if (blob.size === 0) {
    throw new Error("Tab capture produced an empty WebM blob");
  }
  const res = await fetch("/upload", {
    method: "POST",
    headers: {
      "Content-Type": "video/webm",
      "X-Upload-Token": UPLOAD_TOKEN
    },
    body: blob
  });
  if (!res.ok) throw new Error("Failed to upload recorded webm");
  return { size: blob.size };
};
</script>
</body>
</html>`;
}

function startCaptureHelperServer(
  width: number,
  height: number,
  outputVideoPath: string,
  uploadToken: string
): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve, reject) => {
    const html = createRecorderHtml(width, height, uploadToken);
    let boundPort = 0;

    const server = http.createServer((req, res) => {
      if (boundPort && req.headers.host !== `127.0.0.1:${boundPort}`) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      if (req.method === "GET" && req.url === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }
      if (req.method === "POST" && req.url === "/upload") {
        const origin = req.headers.origin;
        if (origin && origin !== `http://127.0.0.1:${boundPort}`) {
          res.writeHead(403);
          res.end("Forbidden origin");
          return;
        }
        if (req.headers["x-upload-token"] !== uploadToken) {
          res.writeHead(403);
          res.end("Invalid upload token");
          return;
        }
        const mediaType = (req.headers["content-type"] ?? "")
          .split(";")[0]
          .trim()
          .toLowerCase();
        if (mediaType !== "video/webm") {
          res.writeHead(415);
          res.end("Unsupported Media Type");
          return;
        }

        const buffers: Buffer[] = [];
        let total = 0;
        let aborted = false;

        req.on("data", (chunk: Buffer) => {
          if (aborted) return;
          total += chunk.length;
          if (total > MAX_UPLOAD_BYTES) {
            aborted = true;
            req.pause();
            res.writeHead(413);
            res.end("Payload too large");
            return;
          }
          buffers.push(chunk);
        });
        req.on("error", () => {
          if (!res.headersSent) res.writeHead(500);
          res.end();
        });
        req.on("end", () => {
          if (aborted) return;
          try {
            fs.mkdirSync(path.dirname(outputVideoPath), { recursive: true });
            fs.writeFileSync(outputVideoPath, Buffer.concat(buffers));
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true }));
          } catch {
            if (!res.headersSent) {
              res.writeHead(500, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "Failed to write capture file" }));
            }
          }
        });
        return;
      }
      res.writeHead(404);
      res.end("Not found");
    });

    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Could not bind capture helper server"));
        return;
      }
      boundPort = addr.port;
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

export async function recordSceneWithTabAudio(
  scenario: DemoScenario,
  scene: DemoScene,
  outputVideoPath: string
): Promise<RecordedSceneResult> {
  const uploadToken = crypto.randomBytes(16).toString("hex");
  const { server, url: helperUrl } = await startCaptureHelperServer(
    scenario.viewport.width,
    scenario.viewport.height,
    outputVideoPath,
    uploadToken
  );

  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
  let hasAppAudio = false;

  try {
    browser = await chromium.launch({
      headless: false,
      args: [
        `--auto-select-tab-capture-source-by-title=${TARGET_TAB_TITLE}`,
        "--autoplay-policy=no-user-gesture-required",
        "--disable-infobars",
        `--window-size=${scenario.viewport.width + 40},${scenario.viewport.height + 120}`,
      ],
    });

    const context = await browser.newContext({
      viewport: scenario.viewport,
    });

    const targetPage = await context.newPage();
    const initialUrl =
      scene.actions[0]?.type === "goto"
        ? new URL(scene.actions[0].url, scenario.baseUrl).toString()
        : scenario.baseUrl;
    const initRes = await targetPage.goto(initialUrl, { waitUntil: "load" });
    if (initRes && initRes.status() >= 400) {
      throw new Error(`Navigation to ${initialUrl} failed with HTTP ${initRes.status()}`);
    }
    await targetPage.waitForTimeout(200);

    const originalTitle = await targetPage.title();
    await targetPage.evaluate((marker) => {
      document.title = marker;
    }, TARGET_TAB_TITLE);

    const recorderPage = await context.newPage();
    await recorderPage.goto(helperUrl, { waitUntil: "domcontentloaded" });

    const captureMeta = await recorderPage.evaluate(async () => {
      const w = window as unknown as {
        __startTabCapture: () => Promise<{ hasAudio: boolean; mimeType: string }>;
      };
      return w.__startTabCapture();
    });
    hasAppAudio = captureMeta.hasAudio;

    await targetPage.bringToFront();
    await targetPage.waitForTimeout(200);
    await targetPage.evaluate((title) => {
      document.title = title;
    }, originalTitle);

    await ensureCursorOverlay(targetPage, scenario.cursorHighlight);

    const remainingActions =
      scene.actions[0]?.type === "goto" ? scene.actions.slice(1) : scene.actions;
    await runDemoActions(
      targetPage,
      scenario.baseUrl,
      remainingActions,
      scenario.cursorHighlight
    );
    await targetPage.waitForTimeout(450);

    await recorderPage.evaluate(async () => {
      const w = window as unknown as {
        __stopTabCapture: () => Promise<{ size: number }>;
      };
      return w.__stopTabCapture();
    });

    await context.close();
  } finally {
    if (browser) {
      await browser.close();
    }
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  return {
    videoPath: outputVideoPath,
    hasAppAudio,
  };
}
