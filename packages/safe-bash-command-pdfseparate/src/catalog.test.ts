import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet, serializeCosNodeBytes } from "@poe-code/pdf-ast";
import { createPdfseparateCommand, runPdfseparateCli } from "./index.js";

for (const retained of [false, true]) {
  it(`preserves catalog metadata and tagged structure through ${retained ? "retained" : "in-memory"} splitting`, async () => {
    const doc = PdfDocument.create();
    const pages = [doc.addPage([101, 200]), doc.addPage([102, 200])];
    const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
    const xmp = new TextEncoder().encode('<?xpacket begin=""?><x:xmpmeta xmlns:x="adobe:ns:meta/">Original metadata</x:xmpmeta><?xpacket end="w"?>');
    dictSet(catalog, "Metadata", doc.cos.allocateObject(cosStream(xmp, { dict: cosDict({ Type: cosName("Metadata"), Subtype: cosName("XML") }) })));
    dictSet(catalog, "MarkInfo", doc.cos.allocateObject(cosDict({ Marked: { kind: "boolean", value: true } })));
    const structure = doc.cos.allocateObject(cosDict({ Type: cosName("StructTreeRoot") }));
    const elements = pages.map(page => doc.cos.allocateObject(cosDict({ Type: cosName("StructElem"), S: cosName("P"), P: structure, Pg: page.ref, K: cosNumber(0) })));
    dictSet(doc.cos.resolveDict(structure)!, "K", cosArray(elements));
    dictSet(catalog, "StructTreeRoot", structure);
    dictSet(catalog, "PageLabels", cosDict({ Nums: cosArray([cosNumber(0), cosDict({ S: cosName("r") })]) }));
    dictSet(catalog, "PageMode", cosName("UseOutlines"));
    dictSet(catalog, "Lang", cosString("en-US"));
    dictSet(catalog, "OutputIntents", cosArray([cosDict({ S: cosName("GTS_PDFA1") })]));
    dictSet(catalog, "Names", doc.cos.allocateObject(cosDict({ Dests: cosDict({ Names: cosArray([cosString("first"), cosArray([pages[0]!.ref, cosName("Fit")])]) }) })));
    dictSet(catalog, "CustomCatalogEntry", cosDict({ Root: doc.cos.rootRef!, Pages: dictGet(catalog, "Pages")! }));
    const input = doc.save(), files = new Map([["in.pdf", input]]), fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    const args = ["in.pdf", "page-%d.pdf"], arguments_ = createCommandArguments(args);
    const result = retained ? await createPdfseparateCommand().execute({
      command: "pdfseparate", args: arguments_.args, argumentValues: arguments_, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
      stdout: { async write() {} }, stderr: { async write() {} },
    }) : await runPdfseparateCli(args, files);
    assert.equal(result.exitCode, 0);
    for (let page = 1; page <= 2; page++) {
      const output = PdfDocument.load(retained ? await readFuseFile(fs, `/page-${page}.pdf`) : files.get(`page-${page}.pdf`)!);
      const copied = output.cos.resolveDict(output.cos.rootRef)!;
      assert.equal(output.pageCount, 1);
      assert.equal(output.getPage(0).getSize().width, 100 + page);
      const metadata = output.cos.resolve(dictGet(copied, "Metadata"));
      assert.equal(metadata?.kind, "stream", "XMP metadata stream must survive splitting");
      if (metadata?.kind === "stream") assert.deepEqual(metadata.rawBytes, xmp);
      assert.deepEqual(serializeCosNodeBytes(dictGet(output.cos.resolveDict(dictGet(copied, "MarkInfo"))!, "Marked")!), new TextEncoder().encode("true"));
      for (const key of ["PageLabels", "PageMode", "Lang", "OutputIntents"]) assert.deepEqual(serializeCosNodeBytes(dictGet(copied, key)!), serializeCosNodeBytes(dictGet(catalog, key)!), key);
      const root = dictGet(copied, "StructTreeRoot"), tree = output.cos.resolveDict(root)!;
      const kids = output.cos.resolveArray(dictGet(tree, "K"))!;
      for (let index = 0; index < 2; index++) {
        const element = output.cos.resolveDict(kids.items[index])!;
        assert.deepEqual(serializeCosNodeBytes(dictGet(element, "P")!), serializeCosNodeBytes(root!), "structure cycles retain their identity");
        assert.deepEqual(serializeCosNodeBytes(dictGet(element, "Pg")!), serializeCosNodeBytes(index === page - 1 ? output.getPage(0).ref : { kind: "null" }));
      }
      const names = output.cos.resolveDict(dictGet(copied, "Names"))!;
      const dests = output.cos.resolveDict(dictGet(names, "Dests"))!;
      const destinations = output.cos.resolveArray(dictGet(dests, "Names"))!;
      const destination = output.cos.resolveArray(destinations.items[1])!;
      assert.deepEqual(serializeCosNodeBytes(destination.items[0]!), serializeCosNodeBytes(page === 1 ? output.getPage(0).ref : { kind: "null" }));
      const custom = output.cos.resolveDict(dictGet(copied, "CustomCatalogEntry"))!;
      assert.deepEqual(serializeCosNodeBytes(dictGet(custom, "Root")!), serializeCosNodeBytes(output.cos.rootRef!));
      assert.deepEqual(serializeCosNodeBytes(dictGet(custom, "Pages")!), serializeCosNodeBytes(dictGet(copied, "Pages")!));
    }
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    assert.equal(files.get("in.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
