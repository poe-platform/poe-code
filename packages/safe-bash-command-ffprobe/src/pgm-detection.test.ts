import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, type FfprobeCommandsOptions } from "./index.js";
import { evalSyncFfprobe } from "./media.js";

// Independent Netpbm fixture; FFprobe 7.0.2 reports pgm, 16x16 on every route.
const pixels = Array.from({ length: 256 }, (_, i) => ((i % 16) * 11 + Math.floor(i / 16) * 7) % 256);
const binary = Buffer.concat([Buffer.from("P5\n16 16\n255\n"), Buffer.from(pixels)]);
const ascii = Buffer.from(`P2\n# grayscale\n16 16\n255\n${pixels.join(" ")}\n`);

async function run(bytes: Uint8Array, target: string, format: string, options: FfprobeCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  try {
    if (target !== "pipe:0") await writeFuseFile(fs, target, bytes);
    const args = ["-v", "error", ...(format ? ["-f", format] : []),
      "-show_entries", "stream=codec_name,width,height", "-of", "json", target];
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand(options).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        for (let offset = 0; offset < bytes.length; offset += 7) yield bytes.subarray(offset, offset + 7);
      } },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    return { ...result, output, diagnostic, args };
  } finally { await fs.destroy(); }
}

for (const format of ["", "image2pipe"]) {
  for (const target of ["pipe:0", "/input.bin", "/input.pgm"]) {
    for (const [name, bytes] of [["binary", binary], ["ASCII", ascii]] as const) {
      it(`detects ${name} PGM through ${target} with ${format || "automatic detection"}`, async () => {
        const result = await run(bytes, target, format);
        expect(result.exitCode, result.diagnostic).toBe(0);
        expect(result.diagnostic).toBe("");
        const expected = { programs: [], stream_groups: [], streams: [{ codec_name: "pgm", width: 16, height: 16 }] };
        expect(JSON.parse(result.output)).toEqual(expected);
        expect(JSON.parse(evalSyncFfprobe(bytes, result.args, () => bytes)!)).toEqual(expected);
      });
    }
  }
  it(`retains input limits for PGM with ${format || "automatic detection"}`, async () => {
    const result = await run(binary, "pipe:0", format, { limits: { maxInputBytes: binary.length - 1 } });
    expect(result.exitCode).not.toBe(0);
    expect(result.diagnostic).toContain("maxInputBytes");
    expect(result.output).toBe("");
  });
}
