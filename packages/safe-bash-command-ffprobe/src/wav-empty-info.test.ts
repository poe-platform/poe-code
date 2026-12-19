import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// FFprobe WASM 5.1.4 recordings; the final 200 bytes are silent mono PCM.
const cases = [
  { name: "NUL-only title", header: "524946460201000057415645666d74201000000001000100401f0000803e0000020010004c4953540e000000494e464f494e414d01000000000064617461c8000000", tags: { title: "" } },
  { name: "empty title replaces Hello", header: "524946461001000057415645666d74201000000001000100401f0000803e0000020010004c4953541c000000494e464f494e414d0600000048656c6c6f00494e414d01000000000064617461c8000000", tags: { title: "" } },
  { name: "absent INFO", header: "52494646ec00000057415645666d74201000000001000100401f0000803e00000200100064617461c8000000", tags: {} }
];

for (const { name, header, tags } of cases) {
  for (const target of ["/in.wav", "-"]) for (const explicit of [false, true]) {
    it(`preserves WAV metadata presence: ${name}, ${target}, forced=${explicit}`, async () => {
      const bytes = Buffer.from(header + "00".repeat(200), "hex");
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
        expect(JSON.parse(output).format.tags ?? {}).toEqual(tags);
        expect(JSON.parse(evalSyncFfprobe(target === "-" ? bytes : undefined, args, () => bytes)!).format.tags ?? {}).toEqual(tags);
      } finally { await fs.destroy(); }
    });
  }
}
