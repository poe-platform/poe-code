import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "./ico-packet-data.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4 data, with BMP reconstruction from FFmpeg icodec.c.
for (const { name, inputHex, packets } of fixtures) {
  it(`exposes ${name} ICO packet bytes in directory order`, async () => {
    const bytes = Buffer.from(inputHex, "hex");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.ico", bytes);
      for (const options of [[], ["-f", "ico"], ["-select_streams", "v:1"]]) {
        const args = ["-v", "error", ...options, "-show_data", "-show_entries", "packet=stream_index,data", "-of", "json", "/in.ico"];
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        const expected = { packets: options[0] === "-select_streams" ? packets.slice(1) : packets };
        expect(JSON.parse(stdout)).toEqual(expected);
        expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
      }
    } finally { await fs.destroy(); }
  });
}

for (const limits of [{ maxInputBytes: 100 }, { maxOutputBytes: 128 }, { maxMemoryBytes: 1 }, { maxPixelsPerFrame: 63 }]) {
  it(`rejects ICO packet output exceeding ${Object.keys(limits)[0]}`, async () => {
    const bytes = Buffer.from(fixtures.find(fixture => fixture.name === "bmp-rgba")!.inputHex, "hex");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.ico", bytes);
      for (const options of [[], ["-f", "ico"]]) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits }).execute({
          command: "ffprobe", ...createCommandArguments(["-v", "error", ...options, "-show_packets", "-show_data", "-of", "json", "/in.ico"]),
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode).toBe(1);
        expect(stderr).toContain("maxInputBytes" in limits && options.length > 0 ? "EFBIG" : Object.keys(limits)[0]);
        expect(stdout).toBe("");
      }
    } finally { await fs.destroy(); }
  });
}

it("hashes reconstructed BMP and verbatim PNG packet bytes", () => {
  const bytes = Buffer.from(fixtures.find(fixture => fixture.name === "bmp-rgba")!.inputHex, "hex");
  const args = ["-v", "error", "-show_data_hash", "sha256", "-show_entries", "packet=stream_index,data_hash", "-of", "json", "/in.ico"];
  expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual({ packets: [
    { stream_index: 0, data_hash: "SHA256:bf8aa9fb81127a6c43cb2b4f0b1af5d4b2b8c17144a4dd7d4e497e31e02256e2" },
    { stream_index: 1, data_hash: "SHA256:e728943856aafebc844d1f66e413252a970eb211ef6fbd31d9c03158db556077" }
  ] });
});
