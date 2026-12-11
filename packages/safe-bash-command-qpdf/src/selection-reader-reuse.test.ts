import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfRetainedDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand } from "./index.js";

for (const [name, pages, opens, widths] of [
  ["consecutive primary selections", [".", "1", ".", "2"], 1, [101, 102]],
  ["switch back from another input", [".", "1", "other.pdf", "1", ".", "2"], 3, [101, 201, 102]],
  ["catalog after another input", ["other.pdf", "1"], 3, [201]],
  ["changed valid password", [".", "--password=owner", "2"], 3, [102]],
  ["changed invalid password", [".", "--password=wrong", "1"], 2, []],
] as const) it(`keeps only the active selection reader: ${name}`, async t => {
  const primary = PdfDocument.create(), other = PdfDocument.create();
  primary.setTitle("Primary information");
  primary.addPage([101, 300]); primary.addPage([102, 300]); other.addPage([201, 300]);
  const input = primary.save({ encrypt: { userPassword: "reader", ownerPassword: "owner" } });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.pdf", input);
  await writeFuseFile(fs, "/other.pdf", other.save());
  const active = new Set<PdfRetainedDocument>();
  let opened = 0;
  const open = PdfRetainedDocument.open;
  t.mock.method(PdfRetainedDocument, "open", async (...args: Parameters<typeof open>) => {
    assert.equal(active.size, 0, "release the previous reader before opening another");
    opened++;
    const document = await open(...args);
    active.add(document);
    const close = document.close.bind(document);
    t.mock.method(document, "close", async () => { await close(); active.delete(document); });
    return document;
  });
  const carrier = createCommandArguments(["--password=reader", "in.pdf", "--decrypt", "--pages", ...pages, "--", "out.pdf"]);
  const diagnostics: Uint8Array[] = [];
  try {
    const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier,
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write() { assert.fail("Unexpected stdout"); } },
      stderr: { async write(bytes) { diagnostics.push(bytes); } } });
    assert.equal(opened, opens);
    assert.equal(active.size, 0, "close the active reader on success and failure");
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    if (name === "changed invalid password") {
      assert.equal(result.exitCode, 2);
      assert.match(Buffer.concat(diagnostics).toString(), /invalid password/);
      await assert.rejects(readFuseFile(fs, "/out.pdf"));
    } else {
      assert.equal(result.exitCode, 0, Buffer.concat(diagnostics).toString());
      const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
      assert.deepEqual(Array.from({ length: output.getPageCount() }, (_, index) => output.getPage(index).getSize().width), widths);
      assert.equal(output.getMetadata().title, "Primary information");
    }
  } finally { await fs.destroy(); }
});
