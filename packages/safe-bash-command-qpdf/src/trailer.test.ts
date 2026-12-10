import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";
import { displayNodeParts } from "./display.js";

for (const fixture of ["compressed-pages", "linearized", "linearized-malformed", "plain"]) {
  for (const flag of [undefined, "--raw-stream-data", "--filtered-stream-data"]) {
    it(`displays the actual ${fixture} trailer dictionary (${flag ?? "display"})`, async () => {
      const document = PdfDocument.create(); document.addPage();
      const input = fixture === "plain" ? document.save() : await readFile(new URL(`./fixtures/${fixture}.pdf`, import.meta.url));
      const trailer = PdfDocument.load(input).cos.revisions[0]!.trailer;
      const expected = Array.from(displayNodeParts(trailer)).join("") + "\n";
      assert.ok(expected.startsWith("<< "));
      assert.ok(expected.includes("/Root "));
      assert.ok(expected.includes("/Size "));
      if (fixture === "compressed-pages") {
        // Native qpdf 12.4.2 reports these XRef dictionary entries.
        for (const entry of ["/Filter /FlateDecode", "/Index [ 0 9 ]", "/Root 2 0 R", "/Size 9", "/Type /XRef", "/Length 38"]) assert.ok(expected.includes(entry));
      }
      const args = ["--show-object=trailer", ...(flag ? [flag] : []), "in.pdf"];
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
        stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } });
      assert.equal(result.exitCode, 0); assert.equal(Buffer.concat(stderr).toString(), ""); assert.equal(Buffer.concat(stdout).toString(), expected);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      for (const buffered of [await runQpdfCli(args, new Map([["in.pdf", input]])), runQpdfCliSync(args, new Map([["in.pdf", input]]))]) {
        assert.equal(buffered.exitCode, 0); assert.equal(buffered.stderr, ""); assert.equal(buffered.stdout, expected);
      }
    });
  }
}

// qpdf/qpdf 534fa9a3c02378ea4725d9361dde16bf3d3d3d32, qpdf/qtest/qpdf/
// newline-before-endstream-nl-objstm.pdf (Apache-2.0; fixtures/qpdf-LICENSE.txt).
for (const flags of [["--json"], ["--json=2", "--json-key=qpdf"], ["--json=2", "--json-key=qpdf", "--json-stream-data=inline"], ["--json=2", "--json-object=trailer"]]) {
  for (const route of ["command", "async", "sync"]) {
    it(`preserves the active xref stream trailer in JSON (${route}, ${flags.join(" ")})`, async () => {
      const input = await readFile(new URL("./fixtures/newline-before-endstream-nl-objstm.pdf", import.meta.url));
      const args = [...flags, "in.pdf"];
      let result;
      if (route === "command") {
        const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const status = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
          stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } });
        result = { ...status, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pdf")), input);
      } else {
        const files = new Map([["in.pdf", input]]);
        result = route === "async" ? await runQpdfCli(args, files) : runQpdfCliSync(args, files);
      }
      assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
      const objects = JSON.parse(result.stdout).qpdf[1];
      // Native qpdf 12.4.2 retains Length even when emitted stream data is inline.
      assert.deepEqual(objects.trailer.value, {
        "/ID": ["b:ff82013f9cede898ae8db2f2f177aa1d", "b:31415926535897932384626433832795"],
        "/Length": 68, "/Root": "2 0 R", "/Size": 17, "/Type": "/XRef", "/W": [1, 2, 1]
      });
      if (flags.includes("--json-stream-data=inline")) assert.equal(objects["obj:16 0 R"].stream.dict["/Length"], undefined);
    });
  }
}
