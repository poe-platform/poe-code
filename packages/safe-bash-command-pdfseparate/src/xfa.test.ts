import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosNull, cosStream, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createPdfseparateCommand, runPdfseparateCli } from "./index.js";

for (const retained of [false, true]) for (const kind of ["packets", "stream", "null"]) {
  it(`retains ${kind} XFA and the selected static page (retained=${retained})`, async () => {
    const source = PdfDocument.create();
    source.addPage().drawText("First page", { x: 10, y: 20 });
    source.addPage().drawText("Selected page", { x: 10, y: 20 });
    const xml = new TextEncoder().encode('<template xmlns="http://www.xfa.org/schema/xfa-template/3.3/"><subform/></template>');
    const packet = source.cos.allocateObject(cosStream(cosDict({}), xml));
    const xfa = kind === "null" ? source.cos.allocateObject(cosNull()) : kind === "stream" ? packet : cosArray([cosString("template"), packet]);
    dictSet(source.cos.resolveDict(source.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([]), XFA: xfa }));
    const input = source.save(), args = ["-f", "2", "-l", "2", "in.pdf", "out.pdf"];
    let bytes: Uint8Array;
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      try {
        const result = await createPdfseparateCommand().execute({
          command: "pdfseparate", args, fs, cwd: "/", env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
          stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
        });
        assert.equal(result.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        bytes = await readFuseFile(fs, "/out.pdf");
      } finally { await fs.destroy(); }
    } else {
      const files = new Map([["in.pdf", input]]);
      assert.deepEqual(await runPdfseparateCli(args, files), { exitCode: 0, stdout: "", stderr: "" });
      assert.deepEqual([...files.keys()], ["in.pdf", "out.pdf"]);
      assert.deepEqual(files.get("in.pdf"), input);
      bytes = files.get("out.pdf")!;
    }
    const output = PdfDocument.load(bytes);
    assert.equal(output.pageCount, 1);
    assert.match(output.extractText(), /Selected page/);
    assert.doesNotMatch(output.extractText(), /First page/);
    const form = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "AcroForm"));
    assert.ok(form);
    assert.deepEqual(output.cos.resolveArray(dictGet(form, "Fields"))!.items, []);
    let copied = output.cos.resolve(dictGet(form, "XFA"));
    if (kind === "null") { assert.equal(copied?.kind, "null"); return; }
    if (kind === "packets") {
      assert.equal(copied?.kind, "array");
      if (copied?.kind !== "array") throw new Error("Expected XFA packets");
      assert.equal(copied.items.length, 2);
      copied = output.cos.resolve(copied.items[1]);
    }
    assert.equal(copied?.kind, "stream");
    if (copied?.kind !== "stream") throw new Error("Expected XFA stream");
    assert.deepEqual(output.cos.decodeStream(copied), xml);
  });
}
