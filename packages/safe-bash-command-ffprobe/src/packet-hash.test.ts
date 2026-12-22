import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import { packetHash, packetHashAlgorithm, packetSourceHash } from "./packet-hash.js";

it.each(["CRC32", "crc32"])("matches recorded FFprobe CRC32 packet output for %s", async algorithm => {
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(4224)] });
  bytes.set(Uint8Array.from({ length: 8448 }, (_, i) => i), 44);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", bytes);
    const args = ["-v", "error", "-of", "json", "-show_entries", "packet=data_hash,size",
      "-show_data_hash", algorithm, "-read_intervals", "%+#1", "/in"];
    let output = "", error = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { error += new TextDecoder().decode(chunk); } }
    });
    expect(error).toBe("");
    expect(result.exitCode).toBe(0);
    // FFprobe 7.0.2, independently checked with zlib over the first 1024 PCM bytes.
    const expected = { packets: [{ size: "1024", data_hash: "CRC32:b70b4c26" }] };
    expect(JSON.parse(output)).toEqual(expected);
  } finally { await fs.destroy(); }
});

it.each([
  ["", "00000000"], ["123456789", "cbf43926"], ["a", "e8b7be43"]
])("matches recorded CRC32 for %j", async (input, expected) => {
  const bytes = new TextEncoder().encode(input);
  const algorithm = packetHashAlgorithm("crc32");
  expect(packetHash(bytes, algorithm)).toBe(`CRC32:${expected}`);
  let output = "";
  for await (const chunk of packetSourceHash({ size: bytes.length, async read(offset, length) {
    return bytes.subarray(offset, offset + length);
  } }, 0, bytes.length, algorithm).chunks()) output += chunk;
  expect(output).toBe(`CRC32:${expected}`);
});

it.each(["crc32", "md5", "sha160", "sha224", "sha256", "sha384", "sha512"] as const)("matches native %s for exact packet spans and empty packets", async algorithm => {
  const bytes = Uint8Array.from({ length: 131087 }, (_, i) => i * 197);
  for (const size of [0, 55, 56, 63, 64, 65, 111, 112, 127, 128, 131073]) {
    const payload = bytes.subarray(7, 7 + size);
    const expected = algorithm.toUpperCase() + ":" + (algorithm === "crc32"
      ? crc32(payload).toString(16).padStart(8, "0")
      : createHash(algorithm === "sha160" ? "sha1" : algorithm).update(payload).digest("hex"));
    expect(packetHash(bytes.subarray(7, 7 + size), algorithm)).toBe(expected);
    const source = packetSourceHash({ size: bytes.length, async read(offset, length) {
      expect(length).toBeLessThanOrEqual(65536);
      return bytes.subarray(offset, offset + length);
    } }, 7, size, algorithm);
    let result = "";
    for await (const chunk of source.chunks()) result += chunk;
    expect(result).toBe(expected);
  }
});

for (const algorithm of ["crc32", "sha256"] as const) it.each(["read", "truncated"])(`does not publish a partial ${algorithm} packet hash after a %s failure`, async failure => {
  const reason = new Error("packet read failed");
  const source = packetSourceHash({ size: 65537, async read(offset, length) {
    if (offset === 0) return new Uint8Array(length);
    if (failure === "read") throw reason;
    return new Uint8Array();
  } }, 0, 65537, algorithm);
  const published: string[] = [];
  const pending = (async () => { for await (const chunk of source.chunks()) published.push(chunk); })();
  if (failure === "read") await expect(pending).rejects.toBe(reason);
  else await expect(pending).rejects.toThrow("Truncated packet data");
  expect(published).toEqual([]);
});

for (const route of ["file", "stdin", "explicit", "sync"]) {
  it(`hashes only WAV packet bytes through ${route}`, async () => {
    const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(16)] });
    bytes.set(Uint8Array.from({ length: 32 }, (_, i) => i), 44);
    const args = ["-v", "error", "-of", "json", "-show_data_hash", "sha256", "-show_entries", "packet=data_hash,size",
      ...(route === "explicit" ? ["-f", "wav"] : []), route === "stdin" ? "-" : "/input.wav"];
    let output = "", error = "";
    if (route === "sync") output = evalSyncFfprobe(undefined, args, () => bytes) ?? "";
    else {
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.wav", bytes);
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { error += new TextDecoder().decode(chunk); } }
      });
      expect(error).toBe(""); expect(result.exitCode).toBe(0);
    }
    expect(JSON.parse(output)).toEqual({ packets: [{ size: "32", data_hash: "SHA256:630dcd2966c4336691125448bbb25b4ff412a49c732db2c8abc1b8581bd710dd" }] });
  });
}

it("hashes large payloads with bounded reads and excludes surrounding bytes", async () => {
  const bytes = Uint8Array.from({ length: 150010 }, (_, i) => i % 251);
  const reads: number[] = [];
  const value = packetSourceHash({ size: bytes.length, async read(offset, length) {
    reads.push(length); return bytes.subarray(offset, offset + length);
  } }, 5, 150000, "sha256");
  let actual = "";
  for await (const chunk of value.chunks()) actual += chunk;
  expect(actual).toBe(packetHash(bytes.subarray(5, 150005), "sha256"));
  expect(Math.max(...reads)).toBeLessThanOrEqual(65536);
  expect(reads.reduce((a, b) => a + b, 0)).toBe(150000);
});

it("rejects unsupported algorithms before reading input", async () => {
  const fs = createMemoryFuseFileSystem();
  let error = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(["-show_data_hash", "invalid", "/missing.wav"]), cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} },
    stderr: { async write(chunk) { error += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode).toBe(1);
  expect(error).toContain("Unknown hash algorithm 'invalid'");
});

it("supports uppercase algorithm names and field selection", () => {
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(16)] });
  bytes.set(Uint8Array.from({ length: 32 }, (_, i) => i), 44);
  const args = ["-of", "json", "-show_data_hash", "MD5", "-show_entries"];
  const combined = JSON.parse(evalSyncFfprobe(undefined, [...args, "packet=data_hash,size", "/i.wav"], () => bytes)!);
  expect(combined.packets[0].data_hash).toBe("MD5:b4ffcb23737cec315a4a4d1aa2a620ce");
  expect(JSON.parse(evalSyncFfprobe(undefined, [...args, "packet=size", "/i.wav"], () => bytes)!))
    .toEqual({ packets: [{ size: "32" }] });
});
