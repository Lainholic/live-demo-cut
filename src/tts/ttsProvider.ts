import fs from "node:fs";
import path from "node:path";
import { GoogleGenAI } from "@google/genai";

export function createWavBuffer(
  pcmData: Buffer,
  sampleRate = 24000,
  numChannels = 1,
  bitsPerSample = 16
): Buffer {
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const header = Buffer.alloc(44);

  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcmData.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcmData.length, 40);

  return Buffer.concat([header, pcmData]);
}

export async function synthesizeFromFile(
  sourceAudioPath: string,
  outputAudioPath: string
): Promise<void> {
  const resolvedSource = path.resolve(sourceAudioPath);
  if (!fs.existsSync(resolvedSource)) {
    throw new Error(`Audio file not found: ${resolvedSource}`);
  }
  fs.mkdirSync(path.dirname(outputAudioPath), { recursive: true });
  fs.copyFileSync(resolvedSource, outputAudioPath);
}

export interface GeminiTtsOptions {
  text: string;
  outputPath: string;
  model: string;
  voice: string;
  stylePrompt?: string;
  apiKey?: string;
}

export async function synthesizeWithGeminiTts(
  options: GeminiTtsOptions
): Promise<void> {
  const apiKey = options.apiKey ?? process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "your_gemini_api_key_here") {
    throw new Error(
      "GEMINI_API_KEY is not set. Set GEMINI_API_KEY in .env or use tts.provider: 'file' with pre-recorded audio files."
    );
  }

  const ai = new GoogleGenAI({ apiKey });
  const prompt = options.stylePrompt
    ? `${options.stylePrompt}\n\n${options.text}`
    : options.text;

  const timeoutMs = 45_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await ai.models.generateContent({
      model: options.model,
      contents: [{ parts: [{ text: prompt }] }],
      config: {
        abortSignal: controller.signal,
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: options.voice,
            },
          },
        },
      },
    });
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`Gemini TTS request timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  const parts = response.candidates?.[0]?.content?.parts ?? [];
  const audioPart = parts.find((p) => p.inlineData?.data);
  const inlineData = audioPart?.inlineData;
  if (!inlineData?.data) {
    throw new Error("Gemini TTS response did not contain audio data.");
  }

  const rawBuffer = Buffer.from(inlineData.data, "base64");
  const mimeType = inlineData.mimeType ?? "audio/L16;rate=24000";

  fs.mkdirSync(path.dirname(options.outputPath), { recursive: true });
  if (mimeType.toLowerCase().includes("wav")) {
    fs.writeFileSync(options.outputPath, rawBuffer);
  } else {
    const rateMatch = /rate=(\d+)/i.exec(mimeType);
    const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
    const wavBuffer = createWavBuffer(rawBuffer, sampleRate, 1, 16);
    fs.writeFileSync(options.outputPath, wavBuffer);
  }
}

export interface OpenAiCompatTtsOptions {
  text: string;
  outputPath: string;
  baseUrl: string;
  model: string;
  voice: string;
  apiKey?: string;
  responseFormat?: "wav" | "mp3" | "opus" | "flac";
}

export async function synthesizeWithOpenAiCompat(
  options: OpenAiCompatTtsOptions
): Promise<void> {
  const endpoint = new URL(
    "/v1/audio/speech",
    options.baseUrl.endsWith("/") ? options.baseUrl : `${options.baseUrl}/`
  ).toString();

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (options.apiKey) {
    headers["Authorization"] = `Bearer ${options.apiKey}`;
  }

  const res = await fetch(endpoint, {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({
      model: options.model,
      voice: options.voice,
      input: options.text,
      response_format: options.responseFormat ?? "wav",
    }),
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    throw new Error(
      `OpenAI-compatible TTS request failed (${res.status}) at ${endpoint}: ${errBody.slice(0, 300)}`
    );
  }

  const audioBytes = Buffer.from(await res.arrayBuffer());
  if (audioBytes.length === 0) {
    throw new Error(`OpenAI-compatible TTS returned empty audio from ${endpoint}`);
  }

  fs.mkdirSync(path.dirname(options.outputPath), { recursive: true });
  fs.writeFileSync(options.outputPath, audioBytes);
}
