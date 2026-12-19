import { describe, it, expect } from "vitest";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { startReviewServer } from "../src/server/reviewServer.js";

function rawRequest(
  port: number,
  reqPath: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: reqPath,
        method: options.method ?? "GET",
        headers: options.headers ?? {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          })
        );
      }
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

describe("reviewServer security and error handling", () => {
  it("enforces Host, Origin, JSON schema, extension allowlist, strict CSP, and Range 416", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ldc-review-sec-"));
    const scenarioPath = path.join(tmpDir, "demo.json");
    const outDir = path.join(tmpDir, "out");
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "sample.srt"), "1\n00:00:00,000 --> 00:00:01,000\nHi\n", "utf8");
    fs.writeFileSync(path.join(outDir, ".env"), "SECRET=123", "utf8");
    fs.writeFileSync(
      scenarioPath,
      JSON.stringify({
        name: "sec-test",
        baseUrl: "http://127.0.0.1:4173",
        scenes: [
          {
            id: "intro",
            title: "Intro",
            narration: "Hello",
            actions: [
              { type: "goto", url: "/" },
              { type: "fill", selector: "#pw", value: "top-secret-pw" },
            ],
          },
        ],
      }),
      "utf8"
    );

    const { server, url } = await startReviewServer({
      scenarioPath,
      outputDir: outDir,
      port: 0,
    });
    const port = Number(new URL(url).port);
    const localHost = `127.0.0.1:${port}`;

    try {
      const badHost = await rawRequest(port, "/api/state", {
        headers: { Host: "evil.rebind.example" },
      });
      expect(badHost.status).toBe(403);

      const csrfPost = await rawRequest(port, "/api/rerun", {
        method: "POST",
        headers: {
          Host: localHost,
          Origin: "https://evil.example",
          "Content-Type": "application/json",
        },
        body: "{}",
      });
      expect(csrfPost.status).toBe(403);

      const nonJsonPost = await rawRequest(port, "/api/rerun", {
        method: "POST",
        headers: { Host: localHost, "Content-Type": "text/plain" },
        body: "{}",
      });
      expect(nonJsonPost.status).toBe(415);

      const nullBody = await rawRequest(port, "/api/rerun", {
        method: "POST",
        headers: { Host: localHost, "Content-Type": "application/json" },
        body: "null",
      });
      expect(nullBody.status).toBe(400);

      const numericSceneId = await rawRequest(port, "/api/rerun", {
        method: "POST",
        headers: { Host: localHost, "Content-Type": "application/json" },
        body: JSON.stringify({ sceneId: 123 }),
      });
      expect(numericSceneId.status).toBe(400);

      const badEncoding = await rawRequest(port, "/media/%", {
        headers: { Host: localHost },
      });
      expect(badEncoding.status).toBe(400);

      const blockedDotEnv = await rawRequest(port, "/media/.env", {
        headers: { Host: localHost },
      });
      expect(blockedDotEnv.status).toBe(403);

      const badRange = await rawRequest(port, "/media/sample.srt", {
        headers: { Host: localHost, Range: "bytes=9999-" },
      });
      expect(badRange.status).toBe(416);

      const rootPage = await rawRequest(port, "/", { headers: { Host: localHost } });
      expect(rootPage.status).toBe(200);
      expect(rootPage.headers["x-content-type-options"]).toBe("nosniff");
      const csp = String(rootPage.headers["content-security-policy"] ?? "");
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("style-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).not.toContain("unsafe-inline");

      const validState = await rawRequest(port, "/api/state", {
        headers: { Host: localHost },
      });
      expect(validState.status).toBe(200);
      expect(validState.body).not.toContain("top-secret-pw");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
