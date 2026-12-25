import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { createUnzipCommand, type UnzipCommandsOptions } from "./index.js";
import reference from "./fixtures/offset-warning.json" with { type: "json" };
import multiple from "./fixtures/zipinfo.json" with { type: "json" };

const original = Buffer.from(reference.archive, "base64");
const displaced = Buffer.concat([Buffer.from(reference.prefix), original]);
const adjusted = Buffer.from(displaced);
const central = adjusted.indexOf(Buffer.from("PK\x01\x02"));
const end = adjusted.indexOf(Buffer.from("PK\x05\x06"));
adjusted.writeUInt32LE(reference.prefix.length, central + 42);
adjusted.writeUInt32LE(central, end + 16);
const warning = reference.reports[0]!.stderr;

async function run(archive: Uint8Array, args: string[], options: UnzipCommandsOptions = {}, scratch = true) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/input.zip", archive);
  const filesystem: CommandContext["fs"] = { ...fs };
  if (!scratch) delete filesystem.createAnonymous;
  let stdout = "", stderr = "";
  const context: CommandContext = {
    command: "unzip", args, fs: filesystem,
    cwd: "/work", env: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
  };
  const result = await createUnzipCommand(options).execute(context);
  return { fs, result: { exitCode: result.exitCode, stdout, stderr } };
}

for (const { mode, ...expected } of reference.reports) {
  test(`unzip ${mode} matches recorded offset correction outcome`, async () => {
    const { fs, result } = await run(displaced, [mode, "input.zip"]);
    assert.deepEqual(result, expected);
    if (mode === "-qq") assert.equal(Buffer.from(await readFuseFile(fs, "/work/a")).toString(), "hello\n");
  });

  test(`unzip ${mode} keeps original and adjusted-prefix archives successful`, async () => {
    for (const archive of [original, adjusted]) {
      const { result } = await run(archive, [mode, "input.zip"]);
      assert.deepEqual(result, {
        exitCode: 0, stdout: expected.stdout.replace(warning, ""), stderr: "",
      });
    }
  });
}

test("unzip warns without anonymous scratch storage", async () => {
  const { result } = await run(displaced, ["-p", "input.zip"], {}, false);
  assert.deepEqual(result, { exitCode: 1, stdout: "hello\n", stderr: warning });
});

test("unzip emits one warning while extracting all recovered members", async () => {
  const archive = Buffer.concat([Buffer.from(reference.prefix), Buffer.from(multiple.archive, "base64")]);
  const { fs, result } = await run(archive, ["-qq", "input.zip"]);
  assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: warning });
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/hello.txt")).toString(), "hello\n");
  assert.equal((await statFusePath(fs, "/work/folder")).type, "directory");
});

test("unzip offset warning preserves member failure and selection statuses", async () => {
  const corrupt = Buffer.from(displaced);
  corrupt[reference.prefix.length + 31]! ^= 1;
  const unsupported = Buffer.from(displaced);
  unsupported.writeUInt16LE(93, reference.prefix.length + 8);
  unsupported.writeUInt16LE(93, central + 10);
  for (const mode of ["-p", "-tqq", "-qq"]) {
    for (const [archive, status] of [[corrupt, 2], [unsupported, 81]] as const) {
      const { fs, result } = await run(archive, [mode, "input.zip"]);
      assert.equal(result.exitCode, status, JSON.stringify(result));
      if (archive === corrupt) assert.ok((mode === "-tqq" ? result.stdout : result.stderr).startsWith(warning));
      await assert.rejects(statFusePath(fs, "/work/a"));
    }
  }
  for (const mode of ["-p", "-Z1"]) {
    const { result } = await run(displaced, [mode, "input.zip", "missing"]);
    assert.equal(result.exitCode, 11);
    assert.ok(result.stderr.startsWith(warning));
  }
});

test("unzip accounts offset diagnostics against the shared text budget before output or extraction", async () => {
  for (const mode of ["-p", "-Z1", "-tqq", "-qq"]) {
    const { fs, result } = await run(displaced, [mode, "input.zip"], { limits: { maxTextBytes: Buffer.byteLength(warning) - 1 } });
    assert.equal(result.exitCode, 2, JSON.stringify(result));
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("text output limit exceeded"));
    await assert.rejects(statFusePath(fs, "/work/a"));
  }
  const { result } = await run(displaced, ["-p", "input.zip"], { limits: { maxTextBytes: Buffer.byteLength(warning) } });
  assert.deepEqual(result, { exitCode: 1, stdout: "hello\n", stderr: warning });
  const listed = await run(displaced, ["-Z1", "input.zip"], { limits: { maxTextBytes: Buffer.byteLength(warning) } });
  assert.equal(listed.result.exitCode, 2);
  assert.equal(listed.result.stdout, "");
});
