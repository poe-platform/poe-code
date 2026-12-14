import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfRetainedDocument, cosArray, cosBool, cosDict, cosName, cosStream, cosString, dictGet, dictSet, serializeCosNodeBytes } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand } from "./index.js";

it("bounds metadata-preserving selection work as unrelated pages and tag objects grow", async t => {
  t.mock.method(globalThis, "setTimeout", (callback: () => void) => { queueMicrotask(callback); return 0; });
  const measurements = [];
  let unrelatedReads = 0, opened = 0;
  const open = PdfRetainedDocument.open;
  t.mock.method(PdfRetainedDocument, "open", async (...args: Parameters<typeof open>) => {
    opened++;
    const document = await open(...args);
    const get = document.objects.get.bind(document.objects);
    t.mock.method(document.objects, "get", async (...args: Parameters<typeof get>) => {
      const object = await get(...args);
      if (object?.value.kind === "dict" && dictGet(object.value, "Unrelated")) unrelatedReads++;
      return object;
    });
    return document;
  });
  for (const pageCount of [142, 284]) {
    unrelatedReads = 0; opened = 0;
    const document = PdfDocument.create();
    document.setTitle("Retained selection");
    document.setAuthor("Regression fixture");
    const tags = [];
    for (let page = 1; page <= pageCount; page++) {
      document.addPage([page + 100, 400]).drawText(`Page ${page}`, { x: 10, y: 20 });
      tags.push(document.cos.allocateObject(cosDict({ Type: cosName("StructElem"), S: cosName("P"), ActualText: cosString(`Tag ${page}`) })));
      document.cos.allocateObject(cosDict({ Unrelated: cosString(`Unreachable ${page}`) }));
    }
    const catalog = document.cos.resolveDict(document.cos.rootRef)!;
    dictSet(catalog, "StructTreeRoot", document.cos.allocateObject(cosDict({ Type: cosName("StructTreeRoot"), K: cosArray(tags) })));
    dictSet(catalog, "MarkInfo", cosDict({ Marked: cosBool(true) }));
    dictSet(catalog, "Metadata", document.cos.allocateObject(cosStream(new TextEncoder().encode("<metadata>retained</metadata>"), { compress: false })));
    const input = document.save();
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", input);
    const counts = { getattr: 0, read: 0, write: 0 };
    const guarded = new Proxy(fs, { get(target, key) {
      if (key === "getattr" || key === "read" || key === "write") return async (...args: never[]) => {
        counts[key]++;
        return Reflect.apply(target[key]!, target, args);
      };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const carrier = createCommandArguments(["in.pdf", "--pages", ".", "1,72,142", "--", "out.pdf"]);
    try {
      const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier,
        cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
        stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write() { assert.fail("Unexpected stdout"); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
      assert.equal(result.exitCode, 0);
      const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
      assert.equal(output.getPageCount(), 3);
      assert.deepEqual([0, 1, 2].map(page => output.getPage(page).getSize().width), [101, 172, 242]);
      const root = output.cos.resolveDict(output.cos.rootRef)!;
      assert.equal(output.getMetadata().title, "Retained selection");
      assert.equal(output.getMetadata().author, "Regression fixture");
      const metadata = output.cos.resolve(dictGet(root, "Metadata"));
      assert.equal(metadata?.kind, "stream");
      if (metadata?.kind === "stream") assert.equal(new TextDecoder().decode(output.cos.decodeStream(metadata)), "<metadata>retained</metadata>");
      const structure = output.cos.resolveDict(dictGet(root, "StructTreeRoot"))!;
      const retainedTags = dictGet(structure, "K");
      assert.equal(retainedTags?.kind, "array");
      // These empty tags have no page association and are pruned during selection.
      if (retainedTags?.kind === "array") assert.equal(retainedTags.items.length, 0);
      assert.deepEqual(output.extractText().trim().split("\n").filter(Boolean), ["Page 1", "Page 72", "Page 142"]);
      assert.deepEqual(serializeCosNodeBytes(dictGet(root, "MarkInfo")!), serializeCosNodeBytes(dictGet(catalog, "MarkInfo")!));
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      t.diagnostic(JSON.stringify({ pageCount, counts }));
      measurements.push(counts);
      assert.equal(opened, 1, "reuse the primary reader for information, pages and catalog");
      assert.equal(unrelatedReads, pageCount, "validate unrelated primary objects only once");
      assert.ok(counts.getattr < pageCount * 8, JSON.stringify(counts));
      assert.ok(counts.read < pageCount * 2, JSON.stringify(counts));
      assert.ok(counts.write < pageCount * 2, JSON.stringify(counts));
    } finally { await fs.destroy(); }
  }
  // Crossing a storage chunk boundary adds fixed I/O even when object work
  // grows linearly; allow that overhead for both source and published readers.
  const boundaryMargin = { getattr: 1000, read: 256, write: 64 };
  for (const key of ["getattr", "read", "write"] as const) assert.ok(measurements[1]![key] <= measurements[0]![key] * 2 + boundaryMargin[key], key);
});
