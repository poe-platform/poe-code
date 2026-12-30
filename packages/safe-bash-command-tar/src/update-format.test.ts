import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createTarCommand } from "./index.js";
import reference from "./fixtures/update-format-reference.json" with { type: "json" };

// Inspect these short regular members independently of the command's parser.
function members(bytes: Uint8Array) {
  const archive = Buffer.from(bytes);
  const result = [];
  for (let offset = 0; offset < archive.length; ) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const field = (start: number, end: number) => header.subarray(start, end).toString().replace(/\0.*$/u, "").trim();
    const size = parseInt(field(124, 136), 8);
    assert.ok(Number.isSafeInteger(size) && size >= 0);
    assert.ok(header[156] === 0 || header[156] === 48);
    result.push({ name: field(0, 100), mtimeNs: String(BigInt(parseInt(field(136, 148), 8)) * 1_000_000_000n),
      mode: parseInt(field(100, 108), 8), payload: archive.subarray(offset + 512, offset + 512 + size).toString() });
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return result;
}

for (const fixture of reference.cases) for (const candidate of fixture.cases) for (const chunkSize of [1, 65536]) {
  test(`tar updates ${fixture.format}, mtime ${candidate.sourceNs}, ${candidate.args.join(" ")}, ${chunkSize}-byte reads`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const original = gunzipSync(Buffer.from(fixture.archive, "base64"));
      await writeFuseFile(fs, "/input.tar", original);
      for (const name of ["data", "tail"]) {
        await writeFuseFile(fs, `/${name}`, Buffer.from(`CURRENT ${name}\n`));
        await setattrFusePath(fs, `/${name}`, { mode: 0o640, mtimeNs: name === "data" ? BigInt(candidate.sourceNs) : 1_000_000_000n });
      }
      const args = createCommandArguments(candidate.args);
      let stdout = "", stderr = "";
      const result = await createTarCommand().execute({
        command: "tar", args: args.args, argumentValues: args, cwd: "/", env: { LC_ALL: "C", TZ: "UTC" },
        fs: { ...fs, read(ino, fh, offset, length, options) { return fs.read(ino, fh, offset, Math.min(length, chunkSize), options); } },
        stdin: { async *[Symbol.asyncIterator]() {} }, signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, candidate.result);
      const updated = await readFuseFile(fs, "/input.tar");
      assert.deepEqual(members(updated), candidate.members);
      if (candidate.unchanged) assert.deepEqual(Buffer.from(updated), original);
    } finally { await fs.destroy(); }
  });
}

for (const fixture of reference.cases) for (const absent of [false, true]) {
  test(`tar still rejects unencodable ${fixture.format} ${absent ? "new" : "newer"} members atomically`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const original = gunzipSync(Buffer.from(fixture.archive, "base64"));
      await writeFuseFile(fs, "/input.tar", original);
      const name = absent ? "new" : "data";
      for (const file of ["tail", name]) {
        await writeFuseFile(fs, `/${file}`, Buffer.from(`CURRENT ${file}\n`));
        await setattrFusePath(fs, `/${file}`, { mtimeNs: absent && file === name ? -1_000_000_000n : 1_000_000_000n });
      }
      const args = createCommandArguments([`--format=${fixture.format}`, ...(!absent ? ["--mtime=@-1"] : []), "-uf", "input.tar", "tail", name]);
      let stdout = "", stderr = "";
      const result = await createTarCommand().execute({
        command: "tar", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
        stdin: { async *[Symbol.asyncIterator]() {} }, signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 2);
      assert.equal(stdout, "");
      assert.match(stderr, /number does not fit USTAR field/u);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.tar")), original);
    } finally { await fs.destroy(); }
  });
}
