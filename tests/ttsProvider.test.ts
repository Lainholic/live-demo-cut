import { describe, it, expect } from "vitest";
import {
  createWavBuffer,
  synthesizeFromFile,
  synthesizeWithOpenAiCompat,
} from "../src/tts/ttsProvider.js";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

describe("TTS provider helpers", () => {
  it("wraps raw 24kHz 16-bit mono PCM into a valid RIFF/WAV buffer", () => {
    const pcm = Buffer.alloc(4800, 0);
    const wav = createWavBuffer(pcm, 24000, 1, 16);
    expect(wav.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(wav.subarray(8, 12).toString("ascii")).toBe("WAVE");
    expect(wav.readUInt32LE(24)).toBe(24000);
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.length).toBe(44 + pcm.length);
  });

  it("copies an existing audio file in file-injection mode and rejects missing files", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ldc-tts-"));
    const src = path.join(tmpDir, "custom.wav");
    const dst = path.join(tmpDir, "out.wav");
    fs.writeFileSync(src, createWavBuffer(Buffer.alloc(100), 24000, 1, 16));

    await synthesizeFromFile(src, dst);
    expect(fs.existsSync(dst)).toBe(true);
    expect(fs.statSync(dst).size).toBe(144);

    await expect(
      synthesizeFromFile(path.join(tmpDir, "missing.wav"), dst)
    ).rejects.toThrow(/audio file not found/i);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("calls POST /v1/audio/speech on an OpenAI-compatible local TTS server and saves WAV", async () => {
    const expectedWav = createWavBuffer(Buffer.alloc(320, 1), 24000, 1, 16);
    let capturedBody: Record<string, unknown> | null = null;
    let capturedPath = "";

    const server = http.createServer((req, res) => {
      capturedPath = req.url ?? "";
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        capturedBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        res.writeHead(200, { "Content-Type": "audio/wav" });
        res.end(expectedWav);
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const port = addr && typeof addr !== "string" ? addr.port : 0;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ldc-oai-tts-"));
    const outPath = path.join(tmpDir, "speech.wav");

    try {
      await synthesizeWithOpenAiCompat({
        text: "안녕하세요, 로컬 음성 테스트입니다.",
        outputPath: outPath,
        baseUrl: `http://127.0.0.1:${port}`,
        model: "supertonic3",
        voice: "M1",
      });

      expect(capturedPath).toBe("/v1/audio/speech");
      expect(capturedBody).toEqual({
        model: "supertonic3",
        voice: "M1",
        input: "안녕하세요, 로컬 음성 테스트입니다.",
        response_format: "wav",
      });
      expect(fs.existsSync(outPath)).toBe(true);
      expect(fs.readFileSync(outPath).equals(expectedWav)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
