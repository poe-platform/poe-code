import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createRustWasmBash} from "./index.js";

const fixtures = JSON.parse(readFileSync(new URL("../tests/fixtures/qpdf-label-parity.json", import.meta.url), "utf8"));
for (const fixture of fixtures.cases) test(`qpdf page labels match JavaScript: ${fixture.args.join(" ")}`, async () => {
  const bytes = Buffer.from(fixtures.pdf, "base64");
  const shell = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes, "/out.pdf": "KEEP"}});
  try {
    const originalNames = (await readFuseDirectory(shell.fs, "/")).map(entry => Buffer.from(entry.name).toString());
    const result = await shell.exec("qpdf " + fixture.args.join(" "));
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [fixture.status, fixture.stdout, fixture.stderr]);
    if (fixture.status !== 0 || !fixture.args.includes("--replace-input")) {
      assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(bytes));
    }
    if (!fixture.outputs["out.pdf"]) assert.equal(Buffer.from(await readFuseFile(shell.fs, "/out.pdf")).toString(), "KEEP");
    assert.deepEqual((await readFuseDirectory(shell.fs, "/")).map(entry => Buffer.from(entry.name).toString()).sort(),
      [...new Set([...originalNames, ...Object.keys(fixture.outputs)])].sort());
    for (const [name, expected] of Object.entries(fixture.outputs)) {
      const doc = PdfDocument.load(await readFuseFile(shell.fs, "/" + name));
      assert.equal(doc.getPageCount(), expected.pages);
      const report = await shell.exec(`qpdf ${name} --json --json-key=pagelabels`);
      assert.deepEqual([report.exitCode, report.stderr], [0, ""]);
      assert.deepEqual(JSON.parse(report.stdout).pagelabels, expected.labels);
    }
  } finally {await shell.dispose();}
});
