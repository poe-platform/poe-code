import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

import cases from "../../../tests/fixtures/media/wav-custom-info.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4 tags; compare automatic/forced, file/stdin and sync routes.
for (const { name, inputHex, tags: expected } of cases) {
  const bytes = Buffer.from(inputHex, "hex");
  for (const target of ["/a.wav", "-"]) for (const explicit of [false, true]) {
    it(`coalesces custom WAV INFO ${name}: ${target}, forced=${explicit}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        if (target !== "-") await writeFuseFile(fs, target, bytes);
        const args = ["-v", "error", ...(explicit ? ["-f", "wav"] : []), "-show_entries", "format_tags", "-of", "json", target];
        let output = "", diagnostic = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            if (target === "-") for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
          } },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, diagnostic).toBe(0);
        expect(JSON.parse(output).format.tags).toEqual(expected);
        expect(JSON.parse(evalSyncFfprobe(target === "-" ? bytes : undefined, args, () => bytes)!).format.tags).toEqual(expected);
      } finally { await fs.destroy(); }
    });
  }
}
