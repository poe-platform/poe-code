import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, cosArray, cosBool, cosDict, cosName, cosNumber, cosStream, cosString, decodePdfString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// Recorded QPDF 12.4.3 results: generation still runs when AcroForm is removed.
for (const route of ["retained", "sync", "async"]) for (const flags of [
  ["--generate-appearances"], ["--remove-acroform"],
  ["--generate-appearances", "--remove-acroform"], ["--remove-acroform", "--generate-appearances"],
]) it(`${route}: ${flags.join(" ")} keeps widgets and the requested appearance`, async () => {
  const doc = PdfDocument.create(), page = doc.addPage([200, 180]);
  page.drawText("Page", { x: 10, y: 150, size: 10 });
  const empty = "/Tx BMC\nEMC\n";
  const appearance = doc.cos.allocateObject(cosStream(Buffer.from(empty), { dict: cosDict({
    Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 100, 20].map(value => cosNumber(value)))
  }) }));
  const widget = doc.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Widget"),
    FT: cosName("Tx"), T: cosString("text"), V: cosString("NEW"), F: cosNumber(4),
    Rect: cosArray([10, 100, 110, 120].map(value => cosNumber(value))), AP: cosDict({ N: appearance }) }));
  dictSet(page.dict, "Annots", cosArray([widget]));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([widget]), NeedAppearances: cosBool(true) }));
  const input = doc.save(), args = ["in.pdf", ...flags, "out.pdf"], keep = Buffer.from("KEEP");
  const memoryBudget = new PdfMemoryBudget(64 * 1024 * 1024);
  let output: Uint8Array;
  if (route === "retained") {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/keep", keep);
    const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
    const result = await createQpdfCommand({ limits: { maxMemoryBytes: 64 * 1024 * 1024, maxInputBytes: 1024 * 1024, maxOutputBytes: 1024 * 1024 } }).execute({
      command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget,
      signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes); } }
    });
    assert.equal(result.exitCode, 0); assert.equal(Buffer.concat(errors).toString(), "");
    output = await readFuseFile(fs, "/out.pdf");
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    assert.deepEqual(await readFuseFile(fs, "/keep"), new Uint8Array(keep));
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } else {
    const files = new Map([["in.pdf", input], ["keep", keep]]);
    const result = route === "sync" ? runQpdfCliSync(args, files, { memoryBudget }) : await runQpdfCli(args, files, undefined, undefined, { memoryBudget });
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
    output = files.get("out.pdf")!;
    assert.deepEqual(files.get("in.pdf"), input); assert.deepEqual(files.get("keep"), keep);
  }
  assert.equal(memoryBudget.liveBytes, 0);
  const result = PdfDocument.load(output);
  assert.equal(!!dictGet(result.cos.resolveDict(result.cos.rootRef)!, "AcroForm"), !flags.includes("--remove-acroform"));
  const annots = result.cos.resolveArray(dictGet(result.getPage(0).dict, "Annots"))!;
  assert.equal(annots.items.length, 1);
  const field = result.cos.resolveDict(annots.items[0])!, value = dictGet(field, "V");
  assert.equal(value?.kind === "string" && decodePdfString(value), "NEW");
  assert.deepEqual(result.cos.resolveArray(dictGet(field, "Rect"))!.items.map(node => node.kind === "number" && node.value), [10, 100, 110, 120]);
  assert.deepEqual(result.getPage(0).getSize(), page.getSize());
  const stream = result.cos.resolve(dictGet(result.cos.resolveDict(dictGet(field, "AP"))!, "N"));
  if (stream?.kind !== "stream") assert.fail("missing appearance");
  const paint = Buffer.from(result.cos.decodeStream(stream)).toString();
  if (flags.includes("--generate-appearances")) assert.ok(paint.includes("(NEW) Tj"), paint);
  else assert.equal(paint, empty);
  assert.ok(result.extractText().includes("Page"));
});
