import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded with @ffmpeg/core 0.12.10: v1/v2 expose the nonzero 32- or
// 64-byte UMID as uppercase hex; v0 and an all-zero UMID omit the tag.
const shortId = "060A2B340101010501010D00130102030405060708090A0B0C0D0E0F10111213";
const longId = "060A2B340101010501010D00330102030405060708090A0B0C0D0E0F101112131415161718191A1B1C1D1E1F202122232425262728292A2B2C2D2E2F30313233";
const expected = { comment: "Story", time_reference: "4294967301", coding_history: "A=PCM,F=8000\r\n" };

function wav(version: number, id: string): Buffer {
  const bytes = Buffer.alloc(734);
  Buffer.from("52494646d602000057415645666d74201000000001000100401f0000803e000002001000", "hex").copy(bytes);
  bytes.write("bext", 36);
  bytes.writeUInt32LE(617, 40);
  bytes.write("Story", 44);
  bytes.writeBigUInt64LE(4294967301n, 44 + 338);
  bytes.writeUInt16LE(version, 44 + 346);
  Buffer.from(id, "hex").copy(bytes, 44 + 348);
  bytes.write("A=PCM,F=8000\r\n", 44 + 602);
  bytes.write("data", 662);
  bytes.writeUInt32LE(64, 666);
  for (let index = 0; index < 64; index++) bytes[670 + index] = index;
  return bytes;
}

for (const [version, id] of [[0, ""], [1, ""], [1, shortId], [2, shortId], [1, longId], [2, longId]] as const) {
  for (const command of ["ffprobe", "ffmpeg"] as const) {
    for (const forced of [false, true]) {
      for (const stdin of [false, true]) {
        it(`bundled ${command} reads WAV v${version} UMID ${id.length / 2}, forced=${forced}, stdin=${stdin}`, async () => {
          const bytes = wav(version, id);
          const fs = createMemoryFuseFileSystem();
          let stdout = "", stderr = "";
          try {
            await writeFuseFile(fs, "/a.wav", bytes);
            const input = stdin ? "-" : "/a.wav";
            const result = await (command === "ffprobe" ? createFfprobeCommand() : createFfmpegCommand()).execute({
              command, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
              args: ["-v", "error", ...(forced ? ["-f", "wav"] : []),
                ...(command === "ffprobe" ? ["-show_entries", "format_tags", "-of", "json", input]
                  : ["-i", input, "-f", "ffmetadata", "-"])],
              stdin: (async function* () {
                if (stdin) for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
              })(),
              stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
              stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            });
            assert.equal(result.exitCode, 0, stderr);
            assert.equal(stderr, "");
            const tags = { ...expected, ...(id ? { umid: "0x" + id } : {}) };
            if (command === "ffprobe") assert.deepEqual(JSON.parse(stdout).format.tags, tags);
            else {
              // FFmetadata escapes '=' and the embedded newline in coding_history.
              assert.ok(stdout.startsWith(";FFMETADATA1\n"));
              for (const [key, value] of Object.entries(tags)) {
                const escaped = value.replaceAll("=", "\\=").replaceAll("\n", "\\\n");
                assert.ok(stdout.includes(`${key}=${escaped}\n`), stdout);
              }
              if (!id) assert.ok(!stdout.includes("umid="), stdout);
            }
          } finally { await fs.destroy(); }
        });
      }
    }
  }
}

for (const command of ["ffprobe", "ffmpeg"] as const) {
  for (const stdin of [false, true]) {
    for (const limited of [false, true]) {
      it(`bundled ${command} retains unknown WAV tags and input limits, stdin=${stdin}, limited=${limited}`, async () => {
        const original = wav(2, longId);
        const info = Buffer.from("4c49535414000000494e464f5a5a5a5a08000000756e6b6e6f776e00", "hex");
        const bytes = Buffer.concat([original.subarray(0, 662), info, original.subarray(662)]);
        bytes.writeUInt32LE(bytes.length - 8, 4);
        const fs = createMemoryFuseFileSystem();
        let stdout = "", stderr = "";
        try {
          await writeFuseFile(fs, "/a.wav", bytes);
          const input = stdin ? "-" : "/a.wav";
          const options = limited ? { limits: { maxInputBytes: 1 } } : {};
          const result = await (command === "ffprobe" ? createFfprobeCommand(options) : createFfmpegCommand(options)).execute({
            command, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            args: ["-v", "error", ...(command === "ffprobe" ? ["-show_entries", "format_tags", "-of", "json", input]
              : ["-i", input, "-f", "ffmetadata", "-"])],
            stdin: (async function* () {
              if (stdin) for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
            })(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
          });
          if (limited) {
            assert.notEqual(result.exitCode, 0);
            assert.ok(stderr.includes("Media input limit exceeded"), stderr);
          } else {
            assert.equal(result.exitCode, 0, stderr);
            assert.equal(stderr, "");
            if (command === "ffprobe") {
              assert.deepEqual(JSON.parse(stdout).format.tags, { ...expected, umid: "0x" + longId, ZZZZ: "unknown" });
            } else {
              assert.ok(stdout.includes(`umid=0x${longId}\n`), stdout);
              assert.ok(stdout.includes("ZZZZ=unknown\n"), stdout);
            }
          }
        } finally { await fs.destroy(); }
      });
    }
  }
}

for (const command of ["ffprobe", "ffmpeg"] as const) {
  it(`bundled ${command} extracts UMID without scanning the complete PCM file`, async () => {
    const bytes = Buffer.concat([wav(1, shortId).subarray(0, 670), Buffer.alloc(1024 * 1024)]);
    bytes.writeUInt32LE(bytes.length - 8, 4);
    bytes.writeUInt32LE(bytes.length - 670, 666);
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "", readBytes = 0;
    const observed = { ...fs, async read(...args: Parameters<typeof fs.read>) {
      const chunk = await fs.read(...args);
      assert.ok(chunk.length <= 65536);
      readBytes += chunk.length;
      return chunk;
    } };
    try {
      await writeFuseFile(fs, "/a.wav", bytes);
      const options = { limits: { maxInputBytes: bytes.length } };
      const result = await (command === "ffprobe" ? createFfprobeCommand(options) : createFfmpegCommand(options)).execute({
        command, fs: observed, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", ...(command === "ffprobe" ? ["-show_entries", "format_tags", "-of", "json", "/a.wav"]
          : ["-i", "/a.wav", "-f", "ffmetadata", "-"])],
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.ok(stdout.includes("0x" + shortId), stdout);
      assert.ok(readBytes < bytes.length / 2, `read ${readBytes} of ${bytes.length} bytes`);
    } finally { await fs.destroy(); }
  });
}
