import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

for (const kind of ["array", "goto"]) for (const range of ["2,1", "2,2,1", "1"]) {
  test(`qpdf preserves primary catalog: ${kind}/${range}`, async () => {
    const input = readFileSync(new URL(`../tests/fixtures/qpdf-catalog-${kind}.pdf`, import.meta.url));
    const shell = await createRustWasmBash({ forceNative: true, cwd: "/", files: { "/in.pdf": input } });
    try {
      for (const mode of ["keep", "remove", "empty"]) {
        const command = mode === "empty" ? `qpdf --empty --pages in.pdf ${range} -- out.pdf`
          : `qpdf in.pdf --pages . ${range} -- ${mode === "remove" ? "--remove-metadata --remove-structure" : ""} out.pdf`;
        const result = await shell.exec(command);
        assert.equal(result.exitCode, 0, result.stderr);
        const report = JSON.parse((await shell.exec("qpdf out.pdf --json")).stdout);
        const objects = report.qpdf[1];
        const resolve = ref => objects[`obj:${ref}`].value;
        const catalog = resolve(objects.trailer.value["/Root"]);
        if (mode === "empty") {
          for (const key of ["/OpenAction", "/Lang", "/Metadata", "/Custom"]) assert.equal(catalog[key], undefined);
          continue;
        }
        assert.equal(catalog["/Lang"], "u:fr-FR");
        assert.deepEqual(catalog["/ViewerPreferences"], { "/DisplayDocTitle": true });
        assert.equal(catalog["/PageMode"], "/UseOutlines");
        assert.equal(catalog["/PageLayout"], "/TwoColumnLeft");
        assert.equal(catalog["/AF"][0], catalog["/Names"]["/EmbeddedFiles"]["/Names"][1]);
        const attachment = await shell.exec("qpdf out.pdf --show-attachment=invoice.xml");
        assert.equal(attachment.stdout, "<invoice/>");
        const target = range === "1" ? null : report.pages[0].object;
        const action = kind === "goto" ? catalog["/OpenAction"]["/D"] : catalog["/OpenAction"];
        assert.deepEqual(action, [target, "/Fit"]);
        assert.equal(catalog["/Custom"]["/Nested"][0]["/Target"], range === "1" ? undefined : target);
        assert.equal(report.pages.length, range.split(",").length);
        if (mode === "remove") {
          for (const key of ["/Metadata", "/MarkInfo", "/StructTreeRoot"]) assert.equal(catalog[key], undefined);
        } else {
          assert.deepEqual(catalog["/MarkInfo"], { "/Marked": false });
          assert.ok(catalog["/StructTreeRoot"]);
          const metadata = await shell.exec(`qpdf out.pdf --show-object=${catalog["/Metadata"].split(" ")[0]} --filtered-stream-data`);
          assert.equal(metadata.stdout, "<metadata/>");
        }
      }
      assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(input));
      const output = await readFuseFile(shell.fs, "/out.pdf");
      const entries = await readFuseDirectory(shell.fs, "/");
      const limited = await shell.exec(`qpdf in.pdf --pages . ${range} -- out.pdf`, { limits: { maxOutputBytes: 100 } });
      assert.equal(limited.exitCode, 2);
      assert.equal(limited.stderr, range === "1" ? "qpdf: could not copy primary PDF catalog\n" : "qpdf: could not copy selected PDF pages\n");
      assert.deepEqual(await readFuseFile(shell.fs, "/out.pdf"), output);
      assert.deepEqual(await readFuseDirectory(shell.fs, "/"), entries);
    } finally { await shell.dispose(); }
  });
}
