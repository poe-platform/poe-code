import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createTarCommand } from "./index.js";
import reference from "./fixtures/update-precision-reference.json" with { type: "json" };

// Read member order, payloads and exact times independently of Tar's parser.
function members(bytes: Uint8Array) {
  const archive = Buffer.from(bytes);
  const result = [];
  let mtime: string | undefined;
  for (let offset = 0; offset < archive.length; ) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const field = (start: number, end: number) => header.subarray(start, end).toString().replace(/\0.*$/u, "").trim();
    const size = parseInt(field(124, 136), 8);
    const payload = archive.subarray(offset + 512, offset + 512 + size);
    if (header[156] === 120) {
      mtime = /(?:^|\n)\d+ mtime=([^\n]+)\n/u.exec(payload.toString())?.[1];
    } else {
      assert.equal(header[156], 48);
      const stamp = mtime ?? String(parseInt(field(136, 148), 8));
      const [whole, fraction = ""] = stamp.replace(/^-/, "").split(".");
      const nanos = (stamp.startsWith("-") ? -1n : 1n) * (BigInt(whole!) * 1_000_000_000n + BigInt(fraction.padEnd(9, "0")));
      result.push({ name: field(0, 100), mtimeNs: String(nanos), payload: payload.toString("base64"), mode: parseInt(field(100, 108), 8) });
      mtime = undefined;
    }
    assert.ok(Number.isSafeInteger(size) && size >= 0);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return result;
}

for (const fixture of reference.cases) for (const candidate of fixture.cases) for (const chunkSize of [1, 65536]) {
  test(`tar updates ${fixture.name} with ${candidate.sourceNs}, ${chunkSize}-byte reads`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const original = gunzipSync(Buffer.from(fixture.archive, "base64"));
      await writeFuseFile(fs, "/input.tar", original);
      await writeFuseFile(fs, "/data", Buffer.from("CURRENT\n"));
      await setattrFusePath(fs, "/data", { mode: 0o640, mtimeNs: BigInt(candidate.sourceNs) });
      assert.equal((await statFusePath(fs, "/data")).mtimeNs, BigInt(candidate.sourceNs));
      const args = createCommandArguments([`--format=${fixture.format}`, "-uf", "input.tar", "data"]);
      let stdout = "", stderr = "";
      const result = await createTarCommand().execute({
        command: "tar", args: args.args, argumentValues: args, cwd: "/", env: { LC_ALL: "C", TZ: "UTC" },
        fs: { ...fs, read(ino, fh, offset, length, options) { return fs.read(ino, fh, offset, Math.min(length, chunkSize), options); } },
        stdin: { async *[Symbol.asyncIterator]() {} }, signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "", stderr: "" });
      const updated = await readFuseFile(fs, "/input.tar");
      assert.deepEqual(members(updated), candidate.members);
      if (candidate.unchanged) assert.deepEqual(Buffer.from(updated), original);
    } finally { await fs.destroy(); }
  });
}
