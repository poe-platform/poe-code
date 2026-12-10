import { createFs, readText } from "../../../tests/helpers/config-filesystem.js";
import { describe, expect, it } from "vitest";
import { writeHumanPromptJsonl } from "./jsonl.js";

describe("writeHumanPromptJsonl", () => {
  it("writes prompt records as JSONL", async () => {
    const fs = await createFs();

    await writeHumanPromptJsonl(
      [
        {
          traceId: "one",
          source: "codex",
          cwd: "/repo",
          timestamp: "2026-06-13T12:00:00.000Z",
          text: "Did you test it?"
        }
      ],
      "/tmp/prompts/human-prompts.jsonl",
      fs
    );

    await expect(readText(fs, "/tmp/prompts/human-prompts.jsonl")).resolves.toBe(
      '{"traceId":"one","source":"codex","cwd":"/repo","timestamp":"2026-06-13T12:00:00.000Z","text":"Did you test it?"}\n'
    );
  });
});
