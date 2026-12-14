import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosBool, cosDict, cosName, cosNumber, cosStream, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

function taggedInput(): Uint8Array {
  const doc = PdfDocument.create();
  const root = doc.cos.allocateObject(cosDict({ Type: cosName("StructTreeRoot") }));
  const tags = [], parents = [];
  for (let index = 0; index < 3; index++) {
    const page = doc.addPage();
    dictSet(page.dict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode("/Link <</MCID 0>> BDC 0 0 10 10 re f EMC"), { compress: false })));
    dictSet(page.dict, "StructParents", cosNumber(index * 2));
    const annotation = doc.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Link"),
      Rect: cosArray([0, 0, 10, 10].map(value => cosNumber(value))), P: page.ref, StructParent: cosNumber(index * 2 + 1) }));
    dictSet(page.dict, "Annots", cosArray([annotation]));
    const tag = doc.cos.allocateObject(cosDict({ Type: cosName("StructElem"), S: cosName("Link"), P: root, Pg: page.ref,
      K: cosArray([cosNumber(0), cosDict({ Type: cosName("OBJR"), Pg: page.ref, Obj: annotation })]) }));
    tags.push(tag);
    parents.push(cosNumber(index * 2), cosArray([tag]), cosNumber(index * 2 + 1), tag);
  }
  const structure = doc.cos.resolveDict(root)!;
  dictSet(structure, "K", cosArray(tags));
  dictSet(structure, "ParentTree", doc.cos.allocateObject(cosDict({ Nums: cosArray(parents) })));
  dictSet(structure, "ParentTreeNextKey", cosNumber(6));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "StructTreeRoot", root);
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "MarkInfo", cosDict({ Marked: cosBool(true) }));
  // Independently establish the relationships that splitting must not discard.
  for (const [index, tag] of tags.entries()) {
    const element = doc.cos.resolveDict(tag)!;
    assert.deepEqual(dictGet(element, "Pg"), doc.getPage(index).ref);
    assert.deepEqual(dictGet(element, "P"), root);
    assert.deepEqual(parents[index * 4 + 3], tag);
    const kids = doc.cos.resolveArray(dictGet(element, "K"))!;
    const objr = doc.cos.resolveDict(kids.items[1])!;
    const annotations = doc.cos.resolveArray(dictGet(doc.getPage(index).dict, "Annots"))!;
    assert.deepEqual(dictGet(objr, "Pg"), doc.getPage(index).ref);
    assert.deepEqual(dictGet(objr, "Obj"), annotations.items[0]);
    assert.deepEqual(dictGet(doc.cos.resolveDict(annotations.items[0])!, "StructParent"), cosNumber(index * 2 + 1));
  }
  return doc.save();
}

for (const route of ["buffered", "sync", "retained"] as const) for (const group of [1, 2, 3, 4]) {
  for (const encrypted of [false, true]) it(`${route}: refuses tagged split group ${group}, encrypted=${encrypted}, before publication`, async () => {
    const files = new Map([["in.pdf", taggedInput()]]);
    if (encrypted) {
      const result = await runQpdfCli(["in.pdf", "encrypted.pdf", "--encrypt", "reader", "owner", "256", "--"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      files.set("in.pdf", files.get("encrypted.pdf")!); files.delete("encrypted.pdf");
    }
    const sentinel = new TextEncoder().encode("existing destination");
    files.set(group === 1 ? "out-1.pdf" : `out-1-${Math.min(group, 3)}.pdf`, sentinel);
    const before = new Map(files);
    const args = ["in.pdf", ...(encrypted ? ["--password=reader"] : []), `--split-pages=${group}`, "out.pdf"];
    const expected = "qpdf: --split-pages cannot preserve tagged PDF structure; splitting documents with /StructTreeRoot is unsupported\n";
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, "/scratch");
        for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
        const errors: Uint8Array[] = [];
        const result = await createQpdfCommand({ limits: { maxMemoryBytes: 8 * 1024 * 1024 } }).execute({ command: "qpdf", args,
          cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
        assert.equal(result.exitCode, 2);
        assert.equal(Buffer.concat(errors).toString(), expected);
        files.clear();
        for (const entry of await readFuseDirectory(fs, "/")) {
          const name = new TextDecoder().decode(entry.name);
          if (name !== "scratch") files.set(name, await readFuseFile(fs, `/${name}`));
        }
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } finally { await fs.destroy(); }
    } else {
      const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
      assert.deepEqual(result, { exitCode: 2, stdout: "", stderr: expected });
    }
    assert.deepEqual(files, before);
  });
}
