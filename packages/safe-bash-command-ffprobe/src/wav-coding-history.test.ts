import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe WASM 5.1.4 outputs, shared with the WAV parser regressions.
const cases: { name: string; inputHex: string; expected: { format: { tags: Record<string, string> } } }[] = JSON.parse(
  readFileSync(new URL("../../mp4-ast/src/fixtures/wav-coding-history.json", import.meta.url), "utf8")
);
for (const { name, inputHex, expected } of cases) {
  for (const trailing of [false, true]) {
    it(`reports Broadcast WAV coding history: ${name}, trailing=${trailing}`, async () => {
      const recorded = Buffer.from(inputHex, "hex");
      const dataOffset = recorded.length - 208;
      const bytes = trailing
        ? Buffer.concat([recorded.subarray(0, 36), recorded.subarray(dataOffset), recorded.subarray(36, dataOffset)])
        : recorded;
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.wav", bytes);
      for (const format of [[], ["-f", "wav"]]) {
        const args = ["-v", "error", ...format, "-show_entries", "format_tags", "-of", "json", "/in.wav"];
        let output = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
        });
        expect(result.exitCode).toBe(0);
        expect(JSON.parse(output)).toEqual(expected);
        expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
      }
    });
  }
}
