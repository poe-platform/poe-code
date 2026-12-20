import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// FFprobe 5.1.4 recording: sixteen stereo PCM16 frames at 8 kHz, after a 104-byte header.
const bytes = Buffer.from("726966662e91cf11a5d628db04c10000a80000000000000077617665f3acd3118cd100c04f8edb8a666d7420f3acd3118cd100c04f8edb8a280000000000000001000200401f0000007d00000400100064617461f3acd3118cd100c04f8edb8a58000000000000000080ff7fc7cfa05bffff0000010000010080ff7fc7cfa05bffff0000010000010080ff7fc7cfa05bffff0000010000010080ff7fc7cfa05bffff000001000001", "hex");
const data = "\n00000000: 0080 ff7f c7cf a05b ffff 0000 0100 0001  .......[........\n00000010: 0080 ff7f c7cf a05b ffff 0000 0100 0001  .......[........\n00000020: 0080 ff7f c7cf a05b ffff 0000 0100 0001  .......[........\n00000030: 0080 ff7f c7cf a05b ffff 0000 0100 0001  .......[........\n";
const dataHash = "SHA256:843955b80423f869a421dd46866b03c247a62ae61ea2fda5d1c5b4fb9947fe6f";

async function probe(target: string, args: string[], limits = {}) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.w64", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: {
      maxInputBytes: bytes.length, maxMemoryBytes: 1048576, maxOutputBytes: 4096, ...limits
    } }).execute({
      command: "ffprobe", ...createCommandArguments(["-v", "error", "-of", "json", ...args, target]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
      } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const target of ["/in.w64", "pipe:0"]) for (const explicit of [false, true]) {
  for (const mode of ["data", "hash", "both"]) {
    it(`reads Wave64 payload ${mode}, ${target}, forced=${explicit}`, async () => {
      const result = await probe(target, [
        ...(explicit ? ["-f", "w64"] : []),
        ...(mode !== "hash" ? ["-show_data"] : []),
        ...(mode !== "data" ? ["-show_data_hash", "sha256"] : []),
        "-show_entries", "packet=size,pos,data,data_hash"
      ]);
      expect(result.stderr).toBe("");
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ packets: [{ size: "64", pos: "104",
        ...(mode !== "hash" ? { data } : {}), ...(mode !== "data" ? { data_hash: dataHash } : {})
      }] });
    });
  }
}

it("exposes the same original Wave64 payload through the synchronous API", () => {
  const output = evalSyncFfprobe(undefined, ["-of", "json", "-show_data", "-show_data_hash", "sha256",
    "-show_entries", "packet=size,pos,data,data_hash", "/in.w64"], () => bytes);
  expect(output).toBeDefined();
  expect(JSON.parse(output!)).toEqual({ packets: [{ size: "64", pos: "104", data, data_hash: dataHash }] });
});

for (const target of ["/in.w64", "pipe:0"]) {
  for (const [limit, value] of [["maxInputBytes", bytes.length - 1], ["maxMemoryBytes", 64], ["maxOutputBytes", 64]] as const) {
    it(`enforces ${limit} for Wave64 packet output through ${target}`, async () => {
      const result = await probe(target, ["-f", "w64", "-show_data", "-show_data_hash", "sha256",
        "-show_entries", "packet=data,data_hash"], { [limit]: value });
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(limit);
    });
  }
}
