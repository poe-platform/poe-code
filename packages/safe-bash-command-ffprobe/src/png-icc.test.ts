import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import cases from "../../mp4-ast/src/fixtures/png-icc.json" with { type: "json" };

// Parser combinations are covered by mp4-ast; exercise command projection and both APIs here.
it("projects PNG ICC side data through asynchronous and synchronous FFprobe", async () => {
  const fixture = cases[0]!;
  const bytes = Buffer.from(fixture.inputHex, "hex");
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.png", bytes);
    for (const [selection, sideData] of [
      ["", fixture.expected], ["=side_data_type", [{ side_data_type: "ICC profile" }]], ["=size", [{ size: 2576 }]]
    ] as const) {
      const args = ["-v", "error", "-show_entries", `frame=width:frame_side_data${selection}`, "-of", "json", "/in.png"];
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: bytes.length, maxOutputBytes: 8192, maxMemoryBytes: 8 * 1024 * 1024, maxCpuMs: 1000
      } }).execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      const expected = { frames: [{ width: 2, side_data_list: sideData }] };
      expect(result.exitCode, diagnostic).toBe(0);
      expect(JSON.parse(output)).toEqual(expected);
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
    }
  } finally { await fs.destroy(); }
});
