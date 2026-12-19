import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface SceneComposeOptions {
  videoPath: string;
  narrationPath: string;
  outputPath: string;
  hasAppAudio: boolean;
  appAudioVolume?: number;
  videoPadSec?: number;
}

export interface SubtitleEntry {
  id: string;
  title: string;
  narration: string;
  startSec: number;
  endSec: number;
}

export interface MediaProbeInfo {
  durationSec: number;
  hasVideo: boolean;
  hasAudio: boolean;
}

export function formatSrtTimestamp(totalSeconds: number): string {
  const clamped = Math.max(0, totalSeconds);
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = Math.floor(clamped % 60);
  const millis = Math.round((clamped - Math.floor(clamped)) * 1000);

  const hh = String(hours).padStart(2, "0");
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  const mmm = String(millis === 1000 ? 999 : millis).padStart(3, "0");
  return `${hh}:${mm}:${ss},${mmm}`;
}

export function formatMmSs(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function generateSrt(entries: SubtitleEntry[]): string {
  return (
    entries
      .map((entry, idx) => {
        const start = formatSrtTimestamp(entry.startSec);
        const end = formatSrtTimestamp(entry.endSec);
        return `${idx + 1}\n${start} --> ${end}\n${entry.narration}`;
      })
      .join("\n\n") + "\n"
  );
}

export function generateTranscriptMarkdown(
  title: string,
  entries: SubtitleEntry[]
): string {
  const lines = [`# ${title}`, "", "## Scene Storyboard & Narration", ""];
  for (const entry of entries) {
    lines.push(
      `### [${formatMmSs(entry.startSec)} - ${formatMmSs(entry.endSec)}] ${entry.title} (\`${entry.id}\`)`
    );
    lines.push("");
    lines.push(entry.narration);
    lines.push("");
  }
  return lines.join("\n");
}

export function buildSceneComposeArgs(options: SceneComposeOptions): string[] {
  const appVol = options.appAudioVolume ?? 0.55;
  const padSec = options.videoPadSec && options.videoPadSec > 0 ? options.videoPadSec : 0;

  const videoFilters = ["scale=trunc(iw/2)*2:trunc(ih/2)*2"];
  if (padSec > 0) {
    videoFilters.push(`tpad=stop_mode=clone:stop_duration=${padSec.toFixed(3)}`);
  }
  const vChain = `[0:v]${videoFilters.join(",")}[vout]`;

  if (options.hasAppAudio) {
    const filterComplex = [
      vChain,
      `[0:a]volume=${appVol},aformat=sample_rates=48000:channel_layouts=stereo[app]`,
      `[1:a]aformat=sample_rates=48000:channel_layouts=stereo,asplit=2[narr_raw][narr_mix]`,
      `[narr_raw]apad[narr_sc]`,
      `[app][narr_sc]sidechaincompress=threshold=0.02:ratio=6:attack=20:release=250[ducked]`,
      `[ducked][narr_mix]amix=inputs=2:duration=longest:dropout_transition=2:normalize=0,apad[aout]`,
    ].join(";");

    return [
      "-y",
      "-i",
      options.videoPath,
      "-i",
      options.narrationPath,
      "-filter_complex",
      filterComplex,
      "-map",
      "[vout]",
      "-map",
      "[aout]",
      "-shortest",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-movflags",
      "+faststart",
      options.outputPath,
    ];
  }

  const filterComplex = [
    vChain,
    `[1:a]aformat=sample_rates=48000:channel_layouts=stereo,apad[aout]`,
  ].join(";");

  return [
    "-y",
    "-i",
    options.videoPath,
    "-i",
    options.narrationPath,
    "-filter_complex",
    filterComplex,
    "-map",
    "[vout]",
    "-map",
    "[aout]",
    "-shortest",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-movflags",
    "+faststart",
    options.outputPath,
  ];
}

export async function probeMedia(filePath: string): Promise<MediaProbeInfo> {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration:stream=codec_type",
    "-of",
    "json",
    filePath,
  ]);
  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string }>;
  };

  let durationSec = Number(parsed.format?.duration ?? 0);
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    try {
      const { stdout: pktOut } = await execFileAsync("ffprobe", [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "packet=pts_time",
        "-of",
        "csv=p=0",
        filePath,
      ]);
      const lines = pktOut
        .split(/\r?\n/)
        .map((l) => Number(l.trim()))
        .filter((n) => Number.isFinite(n) && n >= 0);
      if (lines.length > 0) {
        durationSec = Math.max(...lines);
      }
    } catch {
      durationSec = 0;
    }
  }
  const streams = parsed.streams ?? [];
  return {
    durationSec: Number.isFinite(durationSec) ? durationSec : 0,
    hasVideo: streams.some((s) => s.codec_type === "video"),
    hasAudio: streams.some((s) => s.codec_type === "audio"),
  };
}

export async function composeSceneClip(
  options: SceneComposeOptions
): Promise<MediaProbeInfo> {
  fs.mkdirSync(path.dirname(options.outputPath), { recursive: true });
  let videoPadSec = options.videoPadSec ?? 0;
  if (videoPadSec === 0) {
    const [videoProbe, narrProbe] = await Promise.all([
      probeMedia(options.videoPath),
      probeMedia(options.narrationPath),
    ]);
    if (videoProbe.durationSec > 0 && narrProbe.durationSec > videoProbe.durationSec) {
      videoPadSec = Number((narrProbe.durationSec - videoProbe.durationSec).toFixed(3));
    }
  }
  const args = buildSceneComposeArgs({ ...options, videoPadSec });
  await execFileAsync("ffmpeg", args, { maxBuffer: 20 * 1024 * 1024 });
  return probeMedia(options.outputPath);
}

export async function concatSceneClips(
  clipPaths: string[],
  outputPath: string
): Promise<MediaProbeInfo> {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const listPath = path.join(path.dirname(outputPath), "concat_list.txt");
  const lines = clipPaths.map((p) => {
    const normalized = path.resolve(p).replace(/\\/g, "/").replace(/'/g, "'\\''");
    return `file '${normalized}'`;
  });
  fs.writeFileSync(listPath, lines.join("\n") + "\n", "utf8");

  try {
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listPath,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        outputPath,
      ],
      { maxBuffer: 20 * 1024 * 1024 }
    );
  } finally {
    if (fs.existsSync(listPath)) {
      fs.unlinkSync(listPath);
    }
  }

  return probeMedia(outputPath);
}
