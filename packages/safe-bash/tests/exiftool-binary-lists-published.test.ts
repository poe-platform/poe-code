import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolArguments, createExiftoolCommand } from "../src/commands/exiftool/index.js";

test("bundled ExifTool emits binary list members with newlines through CLI and SDK", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const bytes = new TextEncoder().encode('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:subject><rdf:Bag><rdf:li>alpha,beta</rdf:li><rdf:li>A &amp; B</rdf:li><rdf:li>Ω</rdf:li></rdf:Bag></dc:subject></rdf:Description></rdf:RDF></x:xmpmeta>');
  await writeFuseFile(fs, "/data.xmp", bytes);
  const signal = new AbortController().signal;
  const sdk = createExiftoolArguments({ files: ["data.xmp"], tags: ["Subject"], format: "binary", api: ["ListJoin= / "] }, { signal });
  for (const invocation of [{ args: ["-b", "-Subject", "data.xmp"] }, { args: sdk.args, argumentValues: sdk }]) {
    const stdout: Uint8Array[] = [];
    let stderr = "";
    const result = await createExiftoolCommand().execute({
      command: "exiftool", ...invocation, fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout.push(new Uint8Array(chunk)); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.concat(stdout), Buffer.from("alpha,beta\nA & B\nΩ"));
    assert.deepEqual(await readFuseFile(fs, "/data.xmp"), bytes);
  }
});
