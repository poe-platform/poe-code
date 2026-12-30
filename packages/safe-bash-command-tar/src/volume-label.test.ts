import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createTarCommand, type TarLimits } from "./index.js";
import { headerBytes } from "./format.js";
import fixtures from "./fixtures/volume-label-reference.json" with { type: "json" };

async function run(fs: FuseFileSystem, args: string[], limits: Partial<TarLimits> = {}) {
  const values = createCommandArguments(args);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createTarCommand({ limits }).execute({
    command: "tar", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C.UTF-8", TZ: "UTC" }, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(new Uint8Array(bytes)); } },
    stderr: { async write(bytes) { stderr.push(new Uint8Array(bytes)); } },
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

test("tar reads a single labeled archive without -M and lists the label independently of file selection", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const fixture = fixtures.archives[3]!;
    await writeFuseFile(fs, "/archive", gunzipSync(Buffer.from(fixture.volumes.volume00, "base64")));
    const listed = await run(fs, ["-tf", "archive", "data"]);
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.equal(listed.stdout.toString(), "backup-label Volume 1\ndata\n");
    const verbose = await run(fs, ["-tvf", "archive"]);
    assert.equal(verbose.exitCode, 0, verbose.stderr);
    assert.equal(verbose.stdout.toString().split("\n")[0], "V--------- 0/0               0 2026-12-25 19:06 backup-label Volume 1--Volume Header--");
    const extracted = await run(fs, ["-xOvf", "archive", "data"]);
    assert.equal(extracted.exitCode, 0, extracted.stderr);
    assert.deepEqual(extracted.stdout, gunzipSync(Buffer.from(fixtures.dataGzip, "base64")));
    assert.equal(extracted.stderr, "backup-label Volume 1\ndata\n");
  } finally { await fs.destroy(); }
});

for (const volume of [1, 2]) test(`tar validates the continuation after the label on volume ${volume + 1}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const fixture = fixtures.archives[1]!;
    for (const [index, [name, encoded]] of Object.entries(fixture.volumes).entries()) {
      const bytes = gunzipSync(Buffer.from(encoded, "base64"));
      if (index === volume) bytes.set(headerBytes({ name: "wrong", type: "M", size: 17, linkname: "", mode: 0, uid: 0, gid: 0, mtimeNs: 0n }, "gnu"), 512);
      await writeFuseFile(fs, `/${name}`, bytes);
    }
    const result = await run(fs, ["-xO", ...fixture.args]);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /continuation does not match/);
    assert.deepEqual(result.stdout, gunzipSync(Buffer.from(fixtures.dataGzip, "base64")).subarray(0, volume === 1 ? 1024 : 2048));
  } finally { await fs.destroy(); }
});

test("tar counts later volume labels against header and archive byte limits", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const fixture = fixtures.archives[1]!;
    let size = 0;
    for (const [name, encoded] of Object.entries(fixture.volumes)) {
      const bytes = gunzipSync(Buffer.from(encoded, "base64"));
      size += bytes.length;
      await writeFuseFile(fs, `/${name}`, bytes);
    }
    const headers = await run(fs, ["-t", ...fixture.args], { maxMembers: 7 });
    assert.equal(headers.exitCode, 2);
    assert.match(headers.stderr, /member\/header limit exceeded/);
    const bytes = await run(fs, ["-t", ...fixture.args], { maxArchiveBytes: size - 1 });
    assert.equal(bytes.exitCode, 2);
    assert.match(bytes.stderr, /archive.*byte limit exceeded/);
  } finally { await fs.destroy(); }
});

for (const fixture of fixtures.archives) {
  for (const mode of ["list", "stdout", "extract"] as const) {
    test(`tar reads GNU volume labels: ${fixture.name}/${mode}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, "/dest");
        for (const [name, archive] of Object.entries(fixture.volumes)) {
          await writeFuseFile(fs, `/${name}`, gunzipSync(Buffer.from(archive, "base64")));
        }
        const result = await run(fs, [mode === "list" ? "-t" : mode === "stdout" ? "-xO" : "-x", ...fixture.args,
          ...(mode === "stdout" ? ["data"] : mode === "extract" ? ["-C", "dest"] : [])]);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(result.stdout, mode === "list" ? Buffer.from(fixture.listing)
          : mode === "stdout" ? gunzipSync(Buffer.from(fixtures.dataGzip, "base64")) : Buffer.alloc(0));
        const names = (await readFuseDirectory(fs, "/dest")).map(entry => new TextDecoder().decode(entry.name)).sort();
        assert.deepEqual(names, mode === "extract" ? ["after", "data"] : []);
        if (mode === "extract") {
          for (const [name, expected] of Object.entries(fixtures.files)) {
            const bytes = await readFuseFile(fs, `/dest/${name}`);
            assert.equal(bytes.length, expected.size);
            assert.equal(createHash("sha256").update(bytes).digest("hex"), expected.sha256);
          }
        }
      } finally { await fs.destroy(); }
    });
  }
}
