import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { z } from "zod";

const ActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("goto"),
    url: z.string().min(1),
  }),
  z.object({
    type: z.literal("click"),
    selector: z.string().min(1),
    delayMs: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal("fill"),
    selector: z.string().min(1),
    value: z.string(),
    delayMs: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal("hover"),
    selector: z.string().min(1),
  }),
  z.object({
    type: z.literal("scroll"),
    x: z.number().default(0),
    y: z.number().default(300),
  }),
  z.object({
    type: z.literal("wait"),
    ms: z.number().int().positive(),
  }),
  z.object({
    type: z.literal("assertVisible"),
    selector: z.string().min(1),
    timeoutMs: z.number().int().positive().optional(),
  }),
]);

export type DemoAction = z.infer<typeof ActionSchema>;

const RESERVED_SCENE_IDS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

const SceneSchema = z.object({
  id: z
    .string()
    .min(1)
    .regex(/^[a-zA-Z0-9_-]+$/, "Scene id must be alphanumeric, dash, or underscore")
    .refine(
      (id) => !RESERVED_SCENE_IDS.has(id.toLowerCase()),
      "Scene id cannot be a reserved system or prototype name"
    ),
  title: z.string().min(1),
  narration: z.string().min(1),
  audioFile: z.string().optional(),
  actions: z.array(ActionSchema).min(1),
});

export type DemoScene = z.infer<typeof SceneSchema>;

const TtsSchema = z
  .object({
    provider: z.enum(["gemini", "openai-compat", "file"]).default("gemini"),
    baseUrl: z.string().url().default("http://127.0.0.1:3900"),
    model: z.string().default("gemini-2.5-flash-preview-tts"),
    voice: z.string().default("Kore"),
    stylePrompt: z
      .string()
      .default("차분하고 명확한 IT 제품 소개 톤으로 자연스럽게 읽어주세요."),
  })
  .default({});

const ViewportSchema = z
  .object({
    width: z.number().int().min(320).default(1280),
    height: z.number().int().min(240).default(720),
  })
  .default({});

const ScenarioSchema = z.object({
  name: z
    .string()
    .min(1)
    .regex(/^[a-zA-Z0-9_-]+$/, "Scenario name must be alphanumeric, dash, or underscore"),
  title: z.string().min(1).optional(),
  baseUrl: z.string().url(),
  audioMode: z.enum(["silent", "tab-audio"]).default("silent"),
  viewport: ViewportSchema,
  cursorHighlight: z.boolean().default(true),
  tts: TtsSchema,
  pronunciations: z.record(z.string(), z.string()).default({}),
  scenes: z.array(SceneSchema).min(1),
});

export type DemoScenario = z.infer<typeof ScenarioSchema> & { title: string };

export function parseScenario(
  rawContent: string,
  format: "yaml" | "json"
): DemoScenario {
  const parsed: unknown =
    format === "yaml" ? YAML.parse(rawContent) : JSON.parse(rawContent);

  const result = ScenarioSchema.parse(parsed);

  const seen = new Set<string>();
  for (const scene of result.scenes) {
    const normalized = scene.id.toLowerCase();
    if (seen.has(normalized)) {
      throw new Error(`Duplicate scene id detected: "${scene.id}"`);
    }
    seen.add(normalized);
  }

  return {
    ...result,
    title: result.title ?? result.name,
  };
}

export function loadScenarioFile(filePath: string): DemoScenario {
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Scenario file not found: ${absPath}`);
  }
  const ext = path.extname(absPath).toLowerCase();
  const format: "yaml" | "json" = ext === ".json" ? "json" : "yaml";
  const content = fs.readFileSync(absPath, "utf8");
  return parseScenario(content, format);
}

export function applyPronunciationMap(
  text: string,
  pronunciations: Record<string, string>
): string {
  const entries = Object.entries(pronunciations).sort(
    (a, b) => b[0].length - a[0].length
  );
  let spoken = text;
  for (const [term, replacement] of entries) {
    if (!term) continue;
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    spoken = spoken.replace(new RegExp(escaped, "g"), replacement);
  }
  return spoken;
}
