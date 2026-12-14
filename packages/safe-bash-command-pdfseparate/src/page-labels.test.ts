import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, PdfFileSource, PdfRetainedDocument, copyRetainedPagesChunks, cosArray, cosDict, cosName, cosNumber, cosString, decodePdfString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createPdfseparateCommand, runPdfseparateCli } from "./index.js";

const expected = [
  { style: "D", prefix: "A-", start: 3 },
  { style: "r", prefix: "B-", start: 9 },
  { style: "r", prefix: "B-", start: 10 },
  { style: undefined, prefix: "Appendix", start: 1 },
  { style: undefined, prefix: "Appendix", start: 1 },
];
function fixture(nested: boolean, encrypted: boolean) {
  const doc = PdfDocument.create();
  doc.setTitle("Labelled pages");
  for (let page = 1; page <= expected.length; page++) doc.addPage([100 + page, 200]).drawText(`Page ${page}`, { x: 10, y: 20 });
  const pairs = [0, 1, 3].map(index => {
    const label = expected[index]!;
    return [cosNumber(index), doc.cos.allocateObject(cosDict({
      P: doc.cos.allocateObject(cosString(label.prefix)),
      ...(label.style ? { S: cosName(label.style), St: cosNumber(label.start) } : {}),
    }))];
  });
  const labels = nested ? cosDict({ Kids: cosArray([
    doc.cos.allocateObject(cosDict({ Kids: cosArray(pairs.slice(0, 2).map(pair => doc.cos.allocateObject(cosDict({ Nums: cosArray(pair) })))) })),
    doc.cos.allocateObject(cosDict({ Nums: cosArray(pairs[2]!) })),
  ]) }) : cosDict({ Nums: cosArray(pairs.flat()) });
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "PageLabels", doc.cos.allocateObject(labels));
  return doc.save(encrypted ? { encrypt: { revision: 3, userPassword: "", ownerPassword: "owner", permissions: { copy: false } } } : {});
}
function labels(doc: PdfDocument) {
  const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
  const tree = doc.cos.resolveDict(dictGet(catalog, "PageLabels"))!;
  assert.ok(tree);
  assert.equal(dictGet(tree, "Kids"), undefined, "extracted labels are a flat rebased number tree");
  const nums = doc.cos.resolveArray(dictGet(tree, "Nums"))!;
  const result = [];
  for (let i = 0; i < nums.items.length; i += 2) {
    const index = doc.cos.resolve(nums.items[i]);
    assert.equal(index?.kind, "number");
    if (index?.kind !== "number") assert.fail("label index");
    assert.ok(index.value >= 0 && index.value < doc.pageCount, "label indices must belong to output pages");
    const label = doc.cos.resolveDict(nums.items[i + 1])!;
    const style = doc.cos.resolve(dictGet(label, "S")), prefix = doc.cos.resolve(dictGet(label, "P")), start = doc.cos.resolve(dictGet(label, "St"));
    result.push({ index: index.value, style: style?.kind === "name" ? style.decoded : undefined,
      prefix: prefix?.kind === "string" ? decodePdfString(prefix) : "", start: start?.kind === "number" ? start.value : 1 });
  }
  return result;
}
for (const retained of [false, true]) for (const nested of [false, true]) for (const encrypted of [false, true]) {
  it(`retains selected effective labels and valid rejoin indices (retained=${retained}, nested=${nested}, encrypted=${encrypted})`, async () => {
    const input = fixture(nested, encrypted), files = new Map([["in.pdf", input]]);
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    async function run(args: string[]) {
      if (!retained) return runPdfseparateCli(args, files);
      const carrier = createCommandArguments(args);
      return createPdfseparateCommand().execute({
        command: "pdfseparate", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
        stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
    }
    assert.equal((await run(["-f", "2", "-l", "2", "in.pdf", "single.pdf"])).exitCode, 0);
    const single = PdfDocument.load(retained ? await readFuseFile(fs, "/single.pdf") : files.get("single.pdf")!);
    assert.deepEqual(labels(single), [{ index: 0, ...expected[1] }]);
    assert.equal((await run(["in.pdf", "page-%03d.pdf"])).exitCode, 0);
    const names: string[] = [];
    for (let index = 0; index < expected.length; index++) {
      const name = `page-${String(index + 1).padStart(3, "0")}.pdf`; names.push(name);
      const bytes = retained ? await readFuseFile(fs, `/${name}`) : files.get(name)!;
      if (!retained) await writeFuseFile(fs, `/${name}`, bytes);
      const output = PdfDocument.load(bytes);
      assert.equal(output.pageCount, 1);
      assert.deepEqual(labels(output), [{ index: 0, ...expected[index] }]);
      assert.equal(output.getPage(0).getSize().width, 101 + index);
      assert.equal(output.extractText().trim(), `Page ${index + 1}`);
      assert.equal(output.getMetadata().title, "Labelled pages");
      assert.equal(Boolean(output.cos.encryption), encrypted);
      if (encrypted) assert.equal(output.cos.encryption!.permissions.copy, false);
    }
    if (!encrypted) {
      const storage = { fs, directory: "/scratch" };
      async function* sources() {
        for (const name of names) {
          const source = await PdfFileSource.open(fs, `/${name}`);
          let document: PdfRetainedDocument | undefined;
          try { document = await PdfRetainedDocument.open(source, storage); yield { document, indices: [0] }; }
          finally { await document?.close(); await source.close(); }
        }
      }
      const chunks = [];
      for await (const chunk of copyRetainedPagesChunks(sources(), storage, { includePageLabels: true })) chunks.push(chunk);
      const joined = PdfDocument.load(Buffer.concat(chunks));
      assert.equal(joined.pageCount, expected.length);
      assert.deepEqual(labels(joined), expected.map((label, index) => ({ index, ...label })));
    }
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    assert.equal(files.get("in.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
