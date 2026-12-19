import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadManifest } from "../cache/sceneCache.js";
import { runDemoPipeline } from "../pipeline/runner.js";
import { loadScenarioFile, type DemoScenario } from "../schema/scenario.js";

export interface ReviewServerOptions {
  scenarioPath: string;
  outputDir: string;
  port?: number;
}

const MAX_BODY_BYTES = 64 * 1024;

const ALLOWED_MEDIA_MIMES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".wav": "audio/wav",
  ".srt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

const STRICT_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; media-src 'self' blob:; img-src 'self' data:; frame-ancestors 'none';";

function isAllowedHost(hostHeader: string | undefined, boundPort: number): boolean {
  if (!hostHeader) return false;
  const allowed = new Set([
    `127.0.0.1:${boundPort}`,
    `localhost:${boundPort}`,
  ]);
  return allowed.has(hostHeader.toLowerCase());
}

function isAllowedOrigin(originHeader: string | undefined, boundPort: number): boolean {
  if (!originHeader) return true;
  const allowed = new Set([
    `http://127.0.0.1:${boundPort}`,
    `http://localhost:${boundPort}`,
  ]);
  return allowed.has(originHeader.toLowerCase());
}

function sanitizeScenarioForClient(scenario: DemoScenario) {
  return {
    name: scenario.name,
    title: scenario.title,
    audioMode: scenario.audioMode,
    viewport: scenario.viewport,
    tts: {
      provider: scenario.tts.provider,
      model: scenario.tts.model,
      voice: scenario.tts.voice,
    },
    scenes: scenario.scenes.map((s) => ({
      id: s.id,
      title: s.title,
      narration: s.narration,
    })),
  };
}

export function resolveSafeMediaPath(
  outputDir: string,
  reqPath: string
): { path?: string; contentType?: string; status?: number } {
  let decoded: string;
  try {
    decoded = decodeURIComponent(reqPath.replace(/^\/media\//, ""));
  } catch {
    return { status: 400 };
  }

  const ext = path.extname(decoded).toLowerCase();
  const contentType = ALLOWED_MEDIA_MIMES[ext];
  if (!contentType) {
    return { status: 403 };
  }

  const resolvedBase = path.resolve(outputDir);
  if (!fs.existsSync(resolvedBase)) {
    return { status: 404 };
  }
  const realBase = fs.realpathSync(resolvedBase);
  const candidate = path.resolve(realBase, decoded);
  const prefix = realBase.endsWith(path.sep) ? realBase : realBase + path.sep;

  if (!candidate.startsWith(prefix)) {
    return { status: 403 };
  }
  if (!fs.existsSync(candidate)) {
    return { status: 404 };
  }

  const realTarget = fs.realpathSync(candidate);
  if (!realTarget.startsWith(prefix)) {
    return { status: 403 };
  }
  if (!fs.statSync(realTarget).isFile()) {
    return { status: 404 };
  }

  return { path: realTarget, contentType };
}

function streamMediaFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  filePath: string,
  contentType: string
): void {
  const stat = fs.statSync(filePath);
  const range = req.headers.range;

  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match || (!match[1] && !match[2])) {
      res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
      res.end();
      return;
    }

    let start: number;
    let end: number;
    if (!match[1]) {
      const suffixLen = Number(match[2]);
      if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
        res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
        res.end();
        return;
      }
      start = Math.max(0, stat.size - suffixLen);
      end = stat.size - 1;
    } else {
      start = Number(match[1]);
      end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
    }

    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      start >= stat.size ||
      end < start
    ) {
      res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
      res.end();
      return;
    }

    const chunkSize = end - start + 1;
    res.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
      "Accept-Ranges": "bytes",
      "Content-Length": chunkSize,
      "Content-Type": contentType,
      "X-Content-Type-Options": "nosniff",
    });
    const stream = fs.createReadStream(filePath, { start, end });
    res.on("close", () => stream.destroy());
    stream.on("error", () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
    return;
  }

  res.writeHead(200, {
    "Content-Length": stat.size,
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
  });
  const stream = fs.createReadStream(filePath);
  res.on("close", () => stream.destroy());
  stream.on("error", () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  stream.pipe(res);
}

function readJsonBody(
  req: http.IncomingMessage,
  timeoutMs = 10_000
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      req.pause();
      reject(new Error("BODY_TIMEOUT"));
    }, timeoutMs);

    const cleanup = () => clearTimeout(timer);

    req.on("data", (c: Buffer) => {
      if (settled) return;
      total += c.length;
      if (total > MAX_BODY_BYTES) {
        settled = true;
        cleanup();
        req.pause();
        reject(new Error("BODY_TOO_LARGE"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(new Error("INVALID_JSON"));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new Error("INVALID_JSON"));
      }
    });
    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
  });
}

export function startReviewServer(
  options: ReviewServerOptions
): Promise<{ server: http.Server; url: string }> {
  const requestedPort = options.port ?? 4310;
  const outputDir = path.resolve(options.outputDir);
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const uiPath = path.resolve(currentDir, "../../public/index.html");
  const appJsPath = path.resolve(currentDir, "../../public/app.js");
  const stylesPath = path.resolve(currentDir, "../../public/styles.css");
  let isRunning = false;
  let boundPort = requestedPort;

  const server = http.createServer(async (req, res) => {
    try {
      res.setHeader("X-Content-Type-Options", "nosniff");

      if (!isAllowedHost(req.headers.host, boundPort)) {
        res.writeHead(403, { "Content-Type": "text/plain" });
        res.end("Forbidden host");
        return;
      }

      const urlObj = new URL(req.url ?? "/", `http://127.0.0.1:${boundPort}`);

      if (req.method === "GET" && urlObj.pathname === "/") {
        const html = fs.readFileSync(uiPath, "utf8");
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": STRICT_CSP,
        });
        res.end(html);
        return;
      }

      if (req.method === "GET" && urlObj.pathname === "/app.js") {
        const js = fs.readFileSync(appJsPath, "utf8");
        res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
        res.end(js);
        return;
      }

      if (req.method === "GET" && urlObj.pathname === "/styles.css") {
        const css = fs.readFileSync(stylesPath, "utf8");
        res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" });
        res.end(css);
        return;
      }

      if (req.method === "GET" && urlObj.pathname === "/api/state") {
        const scenario = sanitizeScenarioForClient(loadScenarioFile(options.scenarioPath));
        const manifest = loadManifest(outputDir);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ scenario, manifest, isRunning }));
        return;
      }

      if (req.method === "POST" && urlObj.pathname === "/api/rerun") {
        if (!isAllowedOrigin(req.headers.origin, boundPort)) {
          res.writeHead(403, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Forbidden origin" }));
          return;
        }
        const mediaType = (req.headers["content-type"] ?? "")
          .split(";")[0]
          .trim()
          .toLowerCase();
        if (mediaType !== "application/json") {
          res.writeHead(415, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Content-Type must be application/json" }));
          return;
        }
        if (isRunning) {
          res.writeHead(409, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "A render is already in progress." }));
          return;
        }

        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const status =
            msg === "BODY_TOO_LARGE" ? 413 : msg === "BODY_TIMEOUT" ? 408 : 400;
          res.writeHead(status, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: msg }));
          return;
        }

        if (isRunning) {
          res.writeHead(409, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "A render is already in progress." }));
          return;
        }

        const audioMode = body.audioMode;
        if (
          audioMode !== undefined &&
          audioMode !== "silent" &&
          audioMode !== "tab-audio"
        ) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Invalid audioMode" }));
          return;
        }

        let sceneId: string | undefined;
        if (body.sceneId !== undefined) {
          if (typeof body.sceneId !== "string" || body.sceneId.length === 0) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "sceneId must be a non-empty string" }));
            return;
          }
          sceneId = body.sceneId;
          const scenario = loadScenarioFile(options.scenarioPath);
          if (!scenario.scenes.some((s) => s.id === sceneId)) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: `Unknown sceneId: ${sceneId}` }));
            return;
          }
        }

        isRunning = true;
        try {
          const result = await runDemoPipeline({
            scenarioPath: options.scenarioPath,
            outputDir,
            audioModeOverride: audioMode,
            forceScenes: sceneId ? [sceneId] : undefined,
          });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, take: result.take }));
        } catch (err) {
          console.error("[review] Pipeline error:", err);
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Render failed. Check server logs." }));
        } finally {
          isRunning = false;
        }
        return;
      }

      if (req.method === "GET" && urlObj.pathname.startsWith("/media/")) {
        const resolved = resolveSafeMediaPath(outputDir, urlObj.pathname);
        if (!resolved.path || !resolved.contentType) {
          const status = resolved.status ?? 403;
          res.writeHead(status);
          res.end(status === 400 ? "Bad Request" : status === 404 ? "Not Found" : "Forbidden");
          return;
        }
        streamMediaFile(req, res, resolved.path, resolved.contentType);
        return;
      }

      res.writeHead(404);
      res.end("Not found");
    } catch (err) {
      console.error("[review] Unexpected error:", err);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Internal server error" }));
      }
    }
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(requestedPort, "127.0.0.1", () => {
      const addr = server.address();
      boundPort = addr && typeof addr !== "string" ? addr.port : requestedPort;
      const url = `http://127.0.0.1:${boundPort}`;
      console.log(`[review] Review workspace running at ${url}`);
      resolve({ server, url });
    });
  });
}
