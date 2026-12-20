import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import cases from "./fixtures/pcm-stream-start.json" with { type: "json" };

// Recorded FFprobe 5.1.4 JSON, with the modern empty stream_groups field.
for (const fixture of cases) for (const stdin of [true, false]) {
  it(`omits unknown stream starts for ${fixture.name}, stdin=${stdin}`, async () => {
    const bytes = Buffer.alloc(fixture.inputBytes);
    bytes.set(Buffer.from(fixture.headerHex, "hex"));
    const args = [...fixture.args.slice(0, -1), stdin ? "pipe:0" : "/input"];
    const fs = createMemoryFuseFileSystem();
    let output = "", diagnostic = "";
    try {
      if (!stdin) await writeFuseFile(fs, "/input", bytes);
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () {
          if (stdin) for (let offset = 0; offset < bytes.length; offset += 257) yield bytes.subarray(offset, offset + 257);
        })(),
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result, diagnostic).toEqual({ exitCode: 0 });
      expect(diagnostic).toBe("");
      expect(JSON.parse(output)).toEqual(fixture.expected);
      if (!stdin) expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(fixture.expected);
    } finally { await fs.destroy(); }
  });
}
