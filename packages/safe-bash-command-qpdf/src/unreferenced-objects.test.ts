import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, decodeStreamObject, dictGet, dictSet, serializeCosNodeBytes } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

function fixture(objectStreams: "preserve" | "generate") {
  const doc = PdfDocument.create();
  doc.setCreator("live creator");
  const first = doc.addPage(), second = doc.addPage(), deleted = doc.addPage();
  first.drawText("public first", { x: 20, y: 20, size: 12 });
  second.setRawContentStream("BT /F1 12 Tf 20 20 Td (public second) Tj ET");
  const shared = doc.cos.allocateObject(dictGet(first.dict, "Resources")!);
  dictSet(first.dict, "Resources", shared); dictSet(second.dict, "Resources", shared);
  deleted.setRawContentStream("BT (deleted private slide) Tj ET");
  doc.removePage(2);
  const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
  dictSet(catalog, "PageLabels", doc.cos.allocateObject(cosDict({ Nums: cosArray([cosNumber(0), cosDict({ S: cosName("r") })]) })));
  const attached = doc.cos.allocateObject(cosStream(new TextEncoder().encode("trailer-only payload")));
  dictSet(doc.cos.trailer!, "ApplicationData", cosArray([attached]));
  return doc.save({ objectStreams });
}

const modes = [[], ["--linearize"], ["--stream-data=uncompress"], ["--remove-unreferenced-resources=yes"], ["--object-streams=generate"], ["--qdf"]];
for (const api of ["command", "async", "sync"] as const) for (const objectStreams of ["preserve", "generate"] as const) for (const flags of modes) {
  it(`${api} (${objectStreams} input) drops orphan pages and streams while preserving live roots: ${flags.join(" ") || "rewrite"}`, async () => {
    const input = fixture(objectStreams), original = input.slice(), files = new Map([["in.pdf", input]]);
    const before = PdfDocument.load(input);
    assert.ok(before.extractText().includes("public first"));
    assert.ok(before.extractText().includes("public second"));
    assert.equal([...before.cos.objects.values()].filter(({ value }) => {
      const type = value.kind === "dict" ? dictGet(value, "Type") : undefined;
      return type?.kind === "name" && type.decoded === "Page";
    }).length, 3);
    const args = ["in.pdf", "out.pdf", ...flags];
    let result;
    if (api === "command") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const errors: Uint8Array[] = [];
      result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() { assert.fail("Unexpected stdout"); } }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
      assert.equal(Buffer.concat(errors).toString(), "");
      files.set("out.pdf", await readFuseFile(fs, "/out.pdf"));
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), original);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else result = await (api === "async" ? runQpdfCli(args, files) : runQpdfCliSync(args, files));
    assert.equal(result.exitCode, 0);
    assert.deepEqual(input, original);
    const after = PdfDocument.load(files.get("out.pdf")!);
    assert.equal(after.getPageCount(), 2);
    let pageObjects = 0;
    for (const { value } of after.cos.objects.values()) {
      const type = value.kind === "dict" ? dictGet(value, "Type") : undefined;
      if (type?.kind === "name" && type.decoded === "Page") pageObjects++;
      if (value.kind === "stream") assert.ok(!new TextDecoder().decode(decodeStreamObject(value)).includes("deleted private slide"));
    }
    assert.equal(pageObjects, 2);
    assert.equal(after.extractText(), before.extractText());
    assert.equal(after.getMetadata().creator, "live creator");
    const labels = after.cos.resolveDict(dictGet(after.cos.resolveDict(after.cos.rootRef)!, "PageLabels"));
    assert.ok(labels);
    assert.deepEqual(serializeCosNodeBytes(labels), serializeCosNodeBytes(before.cos.resolveDict(dictGet(before.cos.resolveDict(before.cos.rootRef)!, "PageLabels"))!));
    const application = dictGet(after.cos.trailer!, "ApplicationData");
    assert.equal(application?.kind, "array");
    const attachment = after.cos.resolve(application?.kind === "array" ? application.items[0] : undefined);
    assert.equal(attachment?.kind, "stream");
    if (attachment?.kind === "stream") assert.equal(new TextDecoder().decode(decodeStreamObject(attachment)), "trailer-only payload");
    for (let i = 0; i < 2; i++) assert.deepEqual(after.getPages()[i]!.renderToPng({ scale: 0.1 }), before.getPages()[i]!.renderToPng({ scale: 0.1 }));
  });
}
