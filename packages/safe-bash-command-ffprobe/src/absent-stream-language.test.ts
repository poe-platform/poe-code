import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// FFprobe WASM 5.1.4 recordings: stereo FLAC with and without a PNG cover.
const fixtures = {
  "1": "664c6143000000220240024000000f00000f01f402f000000040348a9791dc41b89796ec3808b5b5262f860000900000000300000009696d6167652f706e6700000007436f7665722033000000080000000800000018000000000000006089504e470d0a1a0a0000000d49484452000000080000000808020000004b6d29dc00000009704859730000000100000001004f25c4d60000001249444154789c63fcc3801db0e0101fa41200d064011aabbfc2410000000049454e44ae426082fff86418003ffc0000000000002e0c",
  "0": "664c6143000000220240024000000f00000f01f402f000000040348a9791dc41b89796ec3808b5b5262f8400002e0d0000004c61766635392e32372e3130300100000015000000656e636f6465723d4c61766635392e32372e313030fff86418003ffc0000000000002e0c"
};

for (const [cover, hex] of Object.entries(fixtures)) {
  for (const writer of ["json", "json=c=1"]) {
    for (const selection of ["a", "v"]) for (const entries of ["stream_tags", "stream_tags=missing"]) {
      it(`preserves FLAC stream tag presence: cover=${cover}, ${writer}, ${selection}, ${entries}`, async () => {
        const bytes = Buffer.from(hex, "hex");
        const args = ["-v", "error", "-select_streams", selection, "-show_entries", entries, "-of", writer, "/input.flac"];
        const expected = { streams: selection === "a" ? [{}] : cover === "0" ? [] : [{ tags:
          entries === "stream_tags" ? { title: "Cover 3", comment: "Cover (front)" } : {} }] };
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, "/input.flac", bytes);
          let output = "", diagnostic = "";
          const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192, maxMemoryBytes: 8388608 } }).execute({
            command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
            signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {} },
            stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
          });
          expect(result.exitCode, diagnostic).toBe(0);
          expect(JSON.parse(output)).toEqual(expected);
          expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
        } finally { await fs.destroy(); }
      });
    }
  }
}

// Untagged 8 kHz mono PCM has no stream metadata dictionary.
for (const [format, hex] of [
  ["aiff", "464f524d0000004041494646434f4d4d000000120001000000090010400bfa0000000000000053534e440000001a0000000000000000000100020003000400050006000700080009"],
  ["au", "2e736e6400000020000000080000000300001f400000000100000000000000000064ff38012cfe70"],
  ["caf", "636166660001000064657363000000000000002040bf4000000000006c70636d000000000000000200000001000000010000001064617461000000000000000c000000000064ff38012cfe70"]
] as const) for (const writer of ["json", "json=c=1"]) {
  it(`omits absent ${format} stream tags in ${writer}`, async () => {
    const bytes = Buffer.from(hex, "hex");
    const args = ["-v", "error", "-f", format, "-show_entries", "stream_tags", "-of", writer, `/input.${format}`];
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, args.at(-1)!, bytes);
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(JSON.parse(output)).toEqual({ streams: [{}] });
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual({ streams: [{}] });
    } finally { await fs.destroy(); }
  });
}
