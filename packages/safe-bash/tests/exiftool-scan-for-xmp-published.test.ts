import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolArguments, createExiftoolCommand, evalSyncExiftool } from "../src/commands/exiftool/index.js";

test("bundled ExifTool scans appended XMP through CLI, SDK and synchronous extraction", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const packet = new TextEncoder().encode('<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>'
    + '<x:xmpmeta xmlns:x="adobe:ns:meta/"><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
    + '<r:Description xmlns:d="http://purl.org/dc/elements/1.1/"><d:subject><r:Bag><r:li>Sky</r:li><r:li>Sea</r:li></r:Bag></d:subject></r:Description>'
    + '</r:RDF></x:xmpmeta><?xpacket end="w"?>');
  const input = new Uint8Array(4 + packet.length);
  input.set([0xff, 0xd8, 0xff, 0xd9]);
  input.set(packet, 4);
  await writeFuseFile(fs, "/image.jpg", input);
  const signal = new AbortController().signal;
  const { args } = createExiftoolArguments({ files: ["image.jpg"], tags: ["Subject"], style: "values", scanForXMP: true }, { signal });
  let stdout = "", stderr = "";
  const context = { command: "exiftool", args, fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
  assert.equal((await createExiftoolCommand().execute(context)).exitCode, 0, stderr);
  assert.equal(stdout, "Sky, Sea\n");
  assert.equal(stderr, "");
  assert.equal(evalSyncExiftool(undefined, ["-scanForXMP", "-s3", "-Subject", "image.jpg"], () => input), stdout);
  assert.equal(evalSyncExiftool(undefined, ["-s3", "-Subject", "image.jpg"], () => input), "");
  await assert.rejects(async () => createExiftoolCommand({ limits: { maxOutputBytes: 1 } }).execute({ ...context,
    stdout: { async write() { assert.fail("refused output must not be published"); } },
    stderr: { async write() { assert.fail("budget errors must propagate"); } },
  }), /output.*exceeded/);
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), input);
  assert.equal((await readFuseDirectory(fs, "/")).length, 1);
});
