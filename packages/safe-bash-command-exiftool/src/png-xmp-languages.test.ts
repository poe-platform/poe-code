import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectPng, pngChunk } from "./png.js";
import { fixture } from "../tests/fixtures.js";

const signal = new AbortController().signal;
// ExifTool 13.59 XMP.pm retains x-default under the base name and gives every
// other rdf:Alt language its own suffix. Seq values remain a single list tag.
const alternatives = [
  { name: "default first", items: '<r:li xml:lang="x-default">Default value</r:li><r:li xml:lang="fr">Valeur française</r:li>', values: { "": "Default value", "-fr": "Valeur française" } },
  { name: "default last", items: '<r:li xml:lang="fr">Valeur française</r:li><r:li xml:lang="x-default">Default value</r:li>', values: { "": "Default value", "-fr": "Valeur française" } },
  { name: "default only", items: '<r:li xml:lang="x-default">Default value</r:li>', values: { "": "Default value" } },
  { name: "French only", items: '<r:li xml:lang="fr">Valeur française</r:li>', values: { "-fr": "Valeur française" } },
  { name: "unqualified", items: '<r:li>Default value</r:li>', values: { "": "Default value" } },
];

for (const compressed of [false, true]) {
  for (const entry of alternatives) {
    test(`PNG XMP ${compressed ? "compressed" : "uncompressed"} ${entry.name} retains language identities in command and sync JSON`, async () => {
      const xml = new TextEncoder().encode('<x:xmpmeta xmlns:x="adobe:ns:meta/"><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description xmlns:d="http://purl.org/dc/elements/1.1/">'
        + '<d:title><r:Alt>' + entry.items + '</r:Alt></d:title>'
        + '<d:description><r:Alt>' + entry.items + '</r:Alt></d:description>'
        + '<d:creator><r:Seq><r:li>Blue, green</r:li><r:li>Red</r:li></r:Seq></d:creator>'
        + '</r:Description></r:RDF></x:xmpmeta>');
      const base = fixture();
      const data = Buffer.concat([Buffer.from("XML:com.adobe.xmp\0"), new Uint8Array([compressed ? 1 : 0, 0, 0, 0]), compressed ? deflateSync(xml) : xml]);
      const input = new Uint8Array(Buffer.concat([base.subarray(0, 33), pngChunk("iTXt", data), base.subarray(33)]));
      const expected = Object.fromEntries(["Title", "Description"].flatMap(name => Object.entries(entry.values).map(([suffix, value]) => [name + suffix, value])));
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/image.png", input);
      for (const [tags, groupFamily] of [[undefined, undefined], [["Title", "Title-fr", "Description", "Description-fr", "Creator"], undefined], [["XMP-dc:Title-fr", "XMP-dc:Description-fr"], 1]] as const) {
        const carrier = createExiftoolArguments({ files: ["image.png"], format: "json", ...(tags ? { tags } : {}), ...(groupFamily ? { groupFamily } : {}) }, { signal });
        let stdout = "", stderr = "";
        const result = await createExiftoolCommand().execute({ command: "exiftool", args: carrier.args, argumentValues: carrier,
          fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = JSON.parse(stdout)[0];
        const sync = evalSyncExiftool(undefined, carrier.args, () => input);
        assert.equal(typeof sync, "string");
        assert.deepEqual(JSON.parse(sync!), [output]);
        if (groupFamily === 1) {
          assert.deepEqual(output, { SourceFile: "image.png", ...Object.fromEntries(Object.entries(expected).filter(([name]) => name.endsWith("-fr")).map(([name, value]) => ["XMP-dc:" + name, value])) });
        } else {
          assert.deepEqual(Object.fromEntries(Object.entries(output).filter(([name]) => name.startsWith("Title") || name.startsWith("Description"))), expected);
          assert.deepEqual(output.Creator, ["Blue, green", "Red"]);
        }
      }
      for (const tag of inspectPng(input, { signal }).tags.filter(tag => tag.name.startsWith("Title") || tag.name.startsWith("Description"))) {
        assert.equal(tag.group, "XMP-dc");
        assert.equal(tag.rawName, tag.name);
        assert.equal(tag.listValues, undefined);
      }
      assert.deepEqual(await readFuseFile(fs, "/image.png"), input);
    });
  }
}
