import { describe, it, expect } from "vitest";
import {
  parseScenario,
  applyPronunciationMap,
  type DemoScenario,
} from "../src/schema/scenario.js";

describe("scenario parser & pronunciation", () => {
  it("parses a valid YAML scenario with defaults", () => {
    const yamlText = `
name: sample-demo
title: Sample App Demo
baseUrl: http://127.0.0.1:4173
audioMode: tab-audio
tts:
  provider: gemini
  voice: Kore
  stylePrompt: 차분한 제품 소개 톤으로 읽어주세요.
pronunciations:
  Playwright: 플레이라이트
  Export: 엑스포트
scenes:
  - id: intro
    title: 첫 화면 소개
    narration: Playwright로 실제 웹앱을 열고 Export 기능을 보여드립니다.
    actions:
      - type: goto
        url: /
      - type: wait
        ms: 500
  - id: export
    title: PDF 내보내기
    narration: 내보내기 버튼을 눌러 PDF를 선택합니다.
    actions:
      - type: click
        selector: "#export-btn"
`;
    const scenario: DemoScenario = parseScenario(yamlText, "yaml");
    expect(scenario.name).toBe("sample-demo");
    expect(scenario.audioMode).toBe("tab-audio");
    expect(scenario.viewport).toEqual({ width: 1280, height: 720 });
    expect(scenario.scenes).toHaveLength(2);
    expect(scenario.scenes[0].id).toBe("intro");
    expect(scenario.scenes[1].actions[0]).toEqual({
      type: "click",
      selector: "#export-btn",
    });
  });

  it("rejects duplicate scene IDs", () => {
    const jsonText = JSON.stringify({
      name: "dup-test",
      baseUrl: "http://127.0.0.1:3000",
      scenes: [
        { id: "s1", title: "A", narration: "첫째", actions: [{ type: "goto", url: "/" }] },
        { id: "s1", title: "B", narration: "둘째", actions: [{ type: "wait", ms: 200 }] },
      ],
    });
    expect(() => parseScenario(jsonText, "json")).toThrow(/duplicate scene id/i);
  });

  it("rejects empty scenes list", () => {
    const jsonText = JSON.stringify({
      name: "empty-test",
      baseUrl: "http://127.0.0.1:3000",
      scenes: [],
    });
    expect(() => parseScenario(jsonText, "json")).toThrow();
  });

  it("applies pronunciation map without mutating original caption text", () => {
    const original = "Playwright로 PDF를 Export하고 API를 호출합니다.";
    const spoken = applyPronunciationMap(original, {
      Playwright: "플레이라이트",
      Export: "엑스포트",
    });
    expect(spoken).toBe("플레이라이트로 PDF를 엑스포트하고 API를 호출합니다.");
    expect(original).toContain("Playwright");
  });

  it("parses openai-compat local TTS provider with default baseUrl", () => {
    const yamlText = `
name: local-tts-demo
baseUrl: http://127.0.0.1:4173
tts:
  provider: openai-compat
  model: supertonic3
  voice: M1
scenes:
  - id: intro
    title: 소개
    narration: 로컬 음성 서버로 생성합니다.
    actions:
      - type: goto
        url: /
`;
    const scenario = parseScenario(yamlText, "yaml");
    expect(scenario.tts.provider).toBe("openai-compat");
    expect(scenario.tts.baseUrl).toBe("http://127.0.0.1:3900");
    expect(scenario.tts.model).toBe("supertonic3");
    expect(scenario.tts.voice).toBe("M1");
  });

  it("rejects reserved scene IDs and case-insensitive duplicates", () => {
    const reserved = JSON.stringify({
      name: "bad-id",
      baseUrl: "http://127.0.0.1:4173",
      scenes: [
        { id: "CON", title: "Bad", narration: "test", actions: [{ type: "goto", url: "/" }] },
      ],
    });
    expect(() => parseScenario(reserved, "json")).toThrow();

    const caseDup = JSON.stringify({
      name: "case-dup",
      baseUrl: "http://127.0.0.1:4173",
      scenes: [
        { id: "Intro", title: "A", narration: "a", actions: [{ type: "goto", url: "/" }] },
        { id: "intro", title: "B", narration: "b", actions: [{ type: "wait", ms: 100 }] },
      ],
    });
    expect(() => parseScenario(caseDup, "json")).toThrow(/duplicate scene id/i);
  });
});
