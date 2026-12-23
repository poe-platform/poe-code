import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import type { ResourceLimits } from "./resources.js";
import { fixture } from "../tests/fixtures.js";
import { pngChunk } from "./png.js";
import fixtures from "./fixtures/json-list-separators.json" with { type: "json" };

async function invoke(fixture: typeof fixtures[number], args: readonly string[], limits: Partial<ResourceLimits> = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from(fixture.docx, "base64");
  await writeFuseFile(fs, "/chart.docx", bytes);
  const argv = createCommandArguments(args);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const result = await createExiftoolCommand({ limits }).execute({
      command: "exiftool", args: argv.args, argumentValues: argv, fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout.push(new Uint8Array(chunk)); } },
      stderr: { async write(chunk) { stderr.push(new Uint8Array(chunk)); } },
    });
    return { stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString(), exitCode: result.exitCode };
  } finally {
    assert.deepEqual(await readFuseFile(fs, "/chart.docx"), new Uint8Array(bytes));
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  }
}

// Recorded ExifTool 13.59 / Archive::Zip 1.68 output, including exact whitespace.
for (const fixture of fixtures) test(`DOCX JSON list separators match native output (${fixture.name})`, async () => {
  for (const { args, ...expected } of fixture.results) {
    assert.deepEqual(await invoke(fixture, args), expected);
  }
});

test("DOCX JSON lists share compact output in the SDK", async () => {
  const fixture = fixtures[0]!;
  const expected = fixture.results[0]!;
  const { args } = createExiftoolArguments({ files: ["chart.docx"], tags: ["TitlesOfParts"], format: "json" }, { signal: new AbortController().signal });
  assert.equal((await invoke(fixture, args)).stdout, expected.stdout);
});

test("DOCX JSON lists retain resource and cancellation checks", async () => {
  const fixture = fixtures[0]!;
  const { args, stdout } = fixture.results[0]!;
  for (const limits of [{ maxWork: 0 }, { maxRetainedBytes: 0 }, { maxOutputBytes: Buffer.byteLength(stdout) - 1 }]) {
    await assert.rejects(invoke(fixture, args, limits), /exceeded/);
  }
  await assert.rejects(invoke(fixture, args, {}, AbortSignal.abort(new Error("stop list output"))), /stop list output/);
});

test("synchronous JSON list output uses compact separators", () => {
  const base = fixture();
  const xml = '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/"><rdf:Description><dc:description><rdf:Bag><rdf:li>Blue</rdf:li><rdf:li>Green</rdf:li></rdf:Bag></dc:description></rdf:Description></rdf:RDF>';
  const chunk = pngChunk("iTXt", new TextEncoder().encode("XML:com.adobe.xmp\0\0\0\0\0" + xml));
  const bytes = new Uint8Array(Buffer.concat([base.subarray(0, 33), chunk, base.subarray(33)]));
  assert.equal(evalSyncExiftool(undefined, ["-j", "-Description", "source.png"], () => bytes),
    '[{\n  "SourceFile": "source.png",\n  "Description": ["Blue","Green"]\n}]\n');
});
