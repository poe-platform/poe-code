import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { evalSyncPdfinfo, evalSyncPdfdetach, pdfinfoCommands } from "../../src/commands/pdfinfo/index.js";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "../shell/helpers.js";

test("PDF inspection preserves encoded bytes through the shell and declines string-only evaluation", async t => {
  const doc = PdfDocument.create(); doc.addPage(); doc.setMetadata({ title: "•" });
  const stream = doc.cos.allocateObject(cosStream(cosDict({ Type: cosName("EmbeddedFile") }), new Uint8Array([42])));
  const name = cosString(new Uint8Array([0xfe, 0xff, 0x20, 0x22]));
  const spec = cosDict({ Type: cosName("Filespec"), F: name, EF: cosDict({ F: stream }) });
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray([cosString("key"), spec]) }) }));
  const input = doc.save();
  assert.equal(evalSyncPdfinfo(input, ["-enc", "Symbol", "-"]), undefined);
  assert.equal(evalSyncPdfdetach(input, ["-list", "-enc", "Symbol", "-"]), undefined);
  assert.ok(evalSyncPdfinfo(input, ["-"])?.includes("•"));
  const { shell, fs } = setup({ cwd: "/" });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  shell.use(pdfinfoCommands()); await writeFuseFile(fs, "/in.pdf", input);
  for (const command of ["pdfinfo", "pdfdetach -list"]) {
    const result = await shell.exec(`${command} -enc Symbol /in.pdf > /encoded`);
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    const bytes = Buffer.from(await readFuseFile(fs, "/encoded"));
    assert.ok(bytes.includes(Buffer.from([0xb7, 0x0a])));
    assert.ok(!bytes.includes(Buffer.from([0xc2, 0xb7])));
  }
});
