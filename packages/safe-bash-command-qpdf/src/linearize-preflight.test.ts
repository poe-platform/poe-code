import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfRetainedDocument, dictGet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand } from "./index.js";

for (const count of [10, 30, 100]) for (const linearize of [false, true]) it(`preflights ${count} pages without rereading their shared parent (linearize=${linearize})`, async t => {
  const input = PdfDocument.create();
  for (let i = 0; i < count; i++) input.addPage([100, 200]);
  const parent = dictGet(input.getPage(0).dict, "Parent")!;
  assert.equal(parent.kind, "ref");
  let parentReads = 0;
  const lookup = PdfRetainedDocument.prototype.lookup;
  t.mock.method(PdfRetainedDocument.prototype, "lookup", function (this: PdfRetainedDocument, ...args: Parameters<typeof lookup>) {
    const node = args[0];
    if (node?.kind === "ref" && parent.kind === "ref" && node.objectNumber === parent.objectNumber) parentReads++;
    return lookup.apply(this, args);
  });
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", input.save());
  const carrier = createCommandArguments(["in.pdf", ...(linearize ? ["--linearize"] : []), "out.pdf"]);
  const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier,
    cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write() {} }, stderr: { async write() {} } });
  assert.equal(result.exitCode, 0);
  assert.ok(parentReads < 10, `shared parent read ${parentReads} times for ${count} pages`);
  const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
  assert.equal(output.pageCount, count);
  for (let i = 0; i < count; i++) assert.deepEqual(output.getPage(i).getMediaBox(), [0, 0, 100, 200]);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  await fs.destroy();
});
