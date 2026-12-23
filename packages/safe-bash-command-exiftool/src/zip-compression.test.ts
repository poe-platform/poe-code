import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createExiftoolCommand } from "./command.js";
import { inspectContainerOrWebp } from "./containers.js";
import { Resources, type ResourceLimits } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";
import cases from "./fixtures/zip-compression.json" with { type: "json" };

async function invoke(bytes: Uint8Array, args: string[], limits: Partial<ResourceLimits> = {}, sdk = false) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/chart.docx", bytes);
  const signal = new AbortController().signal;
  const argv = sdk ? createExiftoolArguments({ files: ["chart.docx"], tags: ["ZipCompression"], format: "json" }, { signal })
    : createCommandArguments([...args, "chart.docx"]);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createExiftoolCommand({ limits }).execute({
    command: "exiftool", args: argv.args, argumentValues: argv, fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(chunk) { stdout.push(new Uint8Array(chunk)); } },
    stderr: { async write(chunk) { stderr.push(new Uint8Array(chunk)); } },
  });
  assert.deepEqual(await readFuseFile(fs, "/chart.docx"), new Uint8Array(bytes));
  assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  return { stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString(), exitCode: result.exitCode };
}

// Recorded ExifTool 13.59 results, with and without Office properties.
for (const fixture of cases) test(`DOCX ZIP compression matches ExifTool for ${fixture.name}`, async () => {
  const actual = await invoke(Buffer.from(fixture.input, "base64"), ["-j", "-ZipCompression"]);
  assert.deepEqual(actual, { stdout: fixture.stdout, stderr: fixture.stderr, exitCode: fixture.exitCode });
});

test("ZIP compression selection supports SDK, groups, numeric output, and exclusions", async () => {
  const fixture = cases.find(item => item.name === "8-1-12")!;
  const bytes = Buffer.from(fixture.input, "base64");
  assert.equal((await invoke(bytes, [], {}, true)).stdout, fixture.stdout);
  assert.equal((await invoke(bytes, ["-s3", "-ZIP:ZipCompression"])).stdout, "Deflated\n");
  assert.equal((await invoke(bytes, ["-s3", "-n", "-ZipCompression"])).stdout, "8\n");
  assert.equal((await invoke(bytes, ["-s3", "-ZipCompression#"])).stdout, "8\n");
  assert.equal((await invoke(bytes, ["-s3", "-ZipCompression", "--ZipCompression"])).stdout, "");
  const [all] = JSON.parse((await invoke(bytes, ["-j"])).stdout);
  assert.equal(all.ZipCompression, "Deflated");
});

test("ZIP compression uses the first local header without inflating document bodies", () => {
  const bytes = Buffer.from(cases.find(item => item.name === "8-0-12")!.input, "base64");
  // A different first local method from the directory/later entries must win.
  bytes.writeUInt16LE(0, 8);
  // Remove property entries from the central-directory count. The document
  // bodies remain deflated, but no metadata decoding is required.
  bytes.writeUInt16LE(3, bytes.length - 12);
  const resources = new Resources({ signal: new AbortController().signal, maxDecodedBytes: 38, maxWork: 1000, maxRetainedBytes: 2000 });
  const tags = inspectContainerOrWebp(bytes, "DOCX", resources)!.tags.filter(tag => tag.name === "ZipCompression");
  assert.equal(tags.length, 1);
  assert.equal(tags[0]!.value, "0");
  assert.equal(tags[0]!.printValue, "None");
  assert.ok(resources.usage.decoded <= 38, "only the first member name may be decoded");
  for (const limits of [{ maxWork: 0 }, { maxRetainedBytes: 0 }]) {
    assert.throws(() => inspectContainerOrWebp(bytes, "DOCX", new Resources({ signal: new AbortController().signal, ...limits })), /budget exceeded/);
  }
});

test("ZIP compression output obeys output admission", async () => {
  await assert.rejects(invoke(Buffer.from(cases[0]!.input, "base64"), ["-j", "-ZipCompression"], { maxOutputBytes: 1 }), /Scalar output bytes exceeded/);
});


test("truncated ZIP headers do not expose a compression tag", () => {
  const bytes = Buffer.from(cases[0]!.input, "base64");
  for (const length of [4, 9, 29, 30]) {
    const result = inspectContainerOrWebp(bytes.subarray(0, length), "DOCX", new Resources({ signal: new AbortController().signal }));
    assert.equal(result!.tags.some(tag => tag.name === "ZipCompression"), false);
  }
});
