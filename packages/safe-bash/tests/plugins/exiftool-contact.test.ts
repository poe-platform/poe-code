import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool flattens XMP creator contact locations in direct and substitution reads", async t => {
  const payload = new TextEncoder().encode('http://ns.adobe.com/xap/1.0/\0<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description xmlns:c="http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/"><c:CreatorContactInfo r:parseType="Resource"><c:CiAdrCity>Boston</c:CiAdrCity><c:CiAdrCtry>USA</c:CiAdrCtry></c:CreatorContactInfo></r:Description></r:RDF>');
  const input = new Uint8Array([255, 216, 255, 225, (payload.length + 2) >>> 8, (payload.length + 2) & 255, ...payload, 255, 217]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/xmp.jpg", input);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const selected = await shell.exec("exiftool -j -CreatorCity -CreatorCountry xmp.jpg");
  assert.equal(selected.exitCode, 0, selected.stderr);
  assert.equal(selected.stderr, "");
  assert.deepEqual(JSON.parse(selected.stdout), [{ SourceFile: "xmp.jpg", CreatorCity: "Boston", CreatorCountry: "USA" }]);
  const substituted = await shell.exec('city=$(exiftool -s3 -CreatorCity xmp.jpg); exiftool -p "$city" xmp.jpg');
  assert.equal(substituted.exitCode, 0, substituted.stderr);
  assert.equal(substituted.stderr, "");
  assert.equal(substituted.stdout, "Boston\n");
  assert.deepEqual(await readFuseFile(fs, "/xmp.jpg"), input);
});
