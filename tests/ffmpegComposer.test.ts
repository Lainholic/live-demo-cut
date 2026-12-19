import { describe, it, expect } from "vitest";
import {
  buildSceneComposeArgs,
  formatSrtTimestamp,
  generateSrt,
  generateTranscriptMarkdown,
} from "../src/composer/ffmpegComposer.js";

describe("FFmpeg composer helpers", () => {
  it("formats SRT timestamps accurately", () => {
    expect(formatSrtTimestamp(0)).toBe("00:00:00,000");
    expect(formatSrtTimestamp(4.52)).toBe("00:00:04,520");
    expect(formatSrtTimestamp(3661.125)).toBe("01:01:01,125");
  });

  it("builds silent-mode compose args with even scaling, apad, tpad, and -shortest", () => {
    const args = buildSceneComposeArgs({
      videoPath: "in.webm",
      narrationPath: "voice.wav",
      outputPath: "out.mp4",
      hasAppAudio: false,
      videoPadSec: 1.25,
    });
    const joined = args.join(" ");
    expect(args).toContain("-i");
    expect(args).toContain("in.webm");
    expect(args).toContain("voice.wav");
    expect(joined).toContain("scale=trunc(iw/2)*2:trunc(ih/2)*2");
    expect(joined).toContain("tpad=stop_mode=clone:stop_duration=1.250");
    expect(joined).toContain("apad[aout]");
    expect(args).toContain("-shortest");
    expect(joined).not.toContain("sidechaincompress");
    expect(args[args.length - 1]).toBe("out.mp4");
  });

  it("builds tab-audio auto-ducking compose args with padded sidechaincompress", () => {
    const args = buildSceneComposeArgs({
      videoPath: "in.webm",
      narrationPath: "voice.wav",
      outputPath: "out.mp4",
      hasAppAudio: true,
    });
    const joined = args.join(" ");
    expect(joined).toContain("[narr_raw]apad[narr_sc]");
    expect(joined).toContain("sidechaincompress");
    expect(joined).toContain("amix=inputs=2");
    expect(args[args.length - 1]).toBe("out.mp4");
  });

  it("generates SRT and Markdown transcript from scene timings", () => {
    const entries = [
      { id: "intro", title: "시작", narration: "안녕하세요.", startSec: 0, endSec: 2.5 },
      { id: "export", title: "저장", narration: "PDF로 저장합니다.", startSec: 2.5, endSec: 6.0 },
    ];
    const srt = generateSrt(entries);
    expect(srt).toContain("1\n00:00:00,000 --> 00:00:02,500\n안녕하세요.");
    expect(srt).toContain("2\n00:00:02,500 --> 00:00:06,000\nPDF로 저장합니다.");

    const md = generateTranscriptMarkdown("My Demo", entries);
    expect(md).toContain("# My Demo");
    expect(md).toContain("00:00");
    expect(md).toContain("PDF로 저장합니다.");
  });
});
