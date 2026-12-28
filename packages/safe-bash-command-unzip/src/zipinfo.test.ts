import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { createUnzipCommand, type UnzipCommandsOptions } from "./index.js";
import reference from "./fixtures/zipinfo.json" with { type: "json" };
import codecs from "./fixtures/zipinfo-codecs.json" with { type: "json" };

async function run(args: string[], options: UnzipCommandsOptions = {}, archive = Buffer.from(reference.archive, "base64")) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/sample.zip", archive);
  let stdout = "", stderr = "";
  const context: CommandContext = {
    command: "unzip", args, fs, cwd: "/work", env: {}, signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]() { throw new Error("inspection must not read stdin"); } },
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
  };
  const result = await createUnzipCommand(options).execute(context);
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["sample.zip"]);
  return { exitCode: result.exitCode, stdout, stderr };
}

for (const [mode, stdout] of Object.entries(reference.reports)) test(`ZipInfo -Z${mode} matches recorded Info-ZIP output`, async () => {
  assert.deepEqual(await run(["-Z" + mode, "sample.zip"]), { exitCode: 0, stdout, stderr: "" });
});

for (const fixture of codecs.cases) {
  for (const [mode, stdout] of Object.entries(fixture.reports)) test(`ZipInfo -Z${mode} method ${fixture.method} matches recorded Info-ZIP output`, async () => {
    assert.deepEqual(await run(["-Z" + mode, "sample.zip"], {}, Buffer.from(fixture.archive, "base64")), { exitCode: 0, stdout, stderr: "" });
  });
}

test("ZipInfo BZIP2 uses bzp2 in medium reports and keeps the verbose description", async () => {
  const archive = Buffer.from(codecs.cases.find(fixture => fixture.method === 12)!.archive, "base64");
  for (const [mode, method] of [["m", / bzp2 /], ["v", /compression method: +bzipped\n/]] as const) {
    const result = await run(["-Z" + mode, "sample.zip"], {}, archive);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, method);
  }
});

test("ZipInfo verbose reports entry metadata without decompressing or extracting", async () => {
  const result = await run(["-Zv", "sample.zip"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  for (const line of ["Central directory entry #1:", "hello.txt", "363a3020", "compressed size:                                6 bytes", "uncompressed size:                              6 bytes", "-rw-r--r--", "Central directory entry #2:", "folder/", "archive comment"]) assert.ok(result.stdout.includes(line), line);
});

test("ZipInfo selects, excludes and reports unmatched members", async () => {
  assert.deepEqual(await run(["-Zl", "sample.zip", "HELLO.*", "-C"]), {
    exitCode: 0, stdout: "-rw-r--r--  2.0 unx        6 t-        6 stor 24-Jan-02 03:04 hello.txt\n", stderr: "",
  });
  assert.deepEqual(await run(["-Z1", "sample.zip", "-x", "folder/*"]), { exitCode: 0, stdout: "hello.txt\n", stderr: "" });
  const missing = await run(["-Zs", "sample.zip", "absent"]);
  assert.deepEqual(missing, { exitCode: 11, stdout: "", stderr: "caution: filename not matched:  absent\n" });
});

test("ZipInfo output and member limits still apply", async () => {
  for (const mode of ["-Zs", "-Zl", "-Zv"]) {
    for (const limits of [{ maxTextBytes: 20 }, { maxMembers: 1 }, { maxTotalBytes: 1 }]) {
      const result = await run([mode, "sample.zip"], { limits });
      assert.equal(result.exitCode, 2, JSON.stringify({ mode, limits, result }));
      assert.match(result.stderr, /limit exceeded/);
    }
  }
});

test("unzip help and build information work without an archive", async () => {
  for (const args of [["-h"], ["-v"], ["-Z", "-h"]]) {
    const result = await run(args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, args[0] === "-v" ? /Safe Bash.*UnZip/ : /usage:.*unzip/);
  }
  const listing = await run(["-v", "sample.zip"]);
  assert.equal(listing.exitCode, 0, listing.stderr);
  assert.match(listing.stdout, /Length {3}Method/);
  assert.match(listing.stdout, /363a3020/);
});

import directories from "./fixtures/zipinfo-eocd.json" with { type: "json" };

for (const fixture of directories.cases) test(`ZipInfo verbose archive header matches Info-ZIP: ${fixture.name}`, async () => {
  const archive = Buffer.from(fixture.archive, "base64");
  const result = await run(["-Zv", "sample.zip"], {}, archive);
  assert.equal(result.exitCode, fixture.exitCode, result.stderr);
  assert.equal(result.stderr, fixture.stderr);
  assert.equal(result.stdout.split("Central directory entry #1:")[0], fixture.header);
  assert.ok(result.stdout.includes("Central directory entry #2:"));
  const limited = await run(["-Zv", "sample.zip"], { limits: { maxTextBytes: Buffer.byteLength(fixture.header) - 1 } }, archive);
  assert.equal(limited.exitCode, 2);
  assert.match(limited.stderr, /text output limit exceeded/);
  assert.ok(Buffer.byteLength(limited.stdout) <= Buffer.byteLength(fixture.header) - 1);
});
