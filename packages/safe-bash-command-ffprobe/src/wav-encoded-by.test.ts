import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Mono 8 kHz PCM, ITCH=Session A and an unknown INFO key. Recorded FFprobe tags.
const bytes = Buffer.from("524946465600000057415645666d74201000000001000100401f0000803e0000020010004c49535426000000494e464f495443480a00000053657373696f6e2041005a5a5a5a08000000756e6b6e6f776e006461746104000000002000e0", "hex");
const expected = { encoded_by: "Session A", ZZZZ: "unknown" };

for (const target of ["/a.wav", "-"]) for (const explicit of [false, true]) {
  it(`normalizes WAV ITCH: ${target}, forced=${explicit}`, async () => {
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
