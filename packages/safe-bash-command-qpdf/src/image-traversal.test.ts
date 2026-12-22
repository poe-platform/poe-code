import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfFileSource, PdfRetainedDocument, PdfMemoryBudget, PdfMutableObjectStore, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { createQpdfCommand } from "./index.js";
import { pageDisplayParts } from "./page-display.js";

for (const count of [8, 64]) for (const indexed of [false, true]) {
  it(`traverses ${count} ${indexed ? "Indexed" : "RGB"} image bindings without reloading their dictionary`, async t => {
    const document = PdfDocument.create(), page = document.addPage();
    const colorSpace = indexed ? cosArray([cosName("Indexed"), cosName("DeviceRGB"), cosNumber(255), cosString(new Uint8Array(768).fill(255))]) : cosName("DeviceRGB");
    const image = document.cos.allocateObject(cosStream(indexed ? Uint8Array.of(0) : Uint8Array.of(255, 0, 0), {
      dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(1), Height: cosNumber(1), BitsPerComponent: cosNumber(8), ColorSpace: colorSpace })
    }));
    const names = Array.from({ length: count }, (_, index) => `Image${index}`);
    dictSet(page.dict, "Resources", cosDict({ XObject: cosDict(names.map(name => [name, image] as const)) }));
    const content = document.cos.allocateObject(cosStream(new TextEncoder().encode("q 1 0 0 1 0 0 cm /Image0 Do Q")));
    dictSet(page.dict, "Contents", content);
    const input = document.save(), fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    const get = PdfMutableObjectStore.prototype.get;
    let dictionaryLoads = 0;
    t.mock.method(PdfMutableObjectStore.prototype, "get", async function (this: PdfMutableObjectStore, ...args: Parameters<typeof get>) {
      const result = await get.apply(this, args);
      if (result?.value.kind === "dict" && result.value.entries.length === count && result.value.entries[0]?.key.decoded === names[0]) dictionaryLoads++;
      return result;
    });
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    try {
      const result = await createQpdfCommand().execute({ command: "qpdf", args: ["in.pdf", "--show-pages", "--with-images"], cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget,
        signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(bytes) { stdout.push(bytes); } }, stderr: { async write(bytes) { stderr.push(bytes); } } });
      assert.equal(result.exitCode, 0); assert.equal(Buffer.concat(stderr).toString(), "");
      assert.equal(Buffer.concat(stdout).toString(), `page 1: ${page.ref.objectNumber} 0 R\n  images:\n${names.map(name => `    /${name}: ${image.objectNumber} 0 R, 1 x 1\n`).join("")}  content:\n    ${content.objectNumber} 0 R\n`);
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      assert.equal(memoryBudget.liveBytes, 0);
      assert.ok(dictionaryLoads <= 1, `Unchanged XObject dictionary parsed ${dictionaryLoads} times`);
    } finally { await fs.destroy(); }
  });
}

for (const outcome of ["complete", "return", "cancel", "budget"]) {
  it(`keeps suspended image frames charged and cleans up after ${outcome}`, async () => {
    const input = PdfDocument.create(), page = input.addPage();
    const image = input.cos.allocateObject(cosStream(Uint8Array.of(255, 0, 0), {
      dict: cosDict({ Subtype: cosName("Image"), Width: cosNumber(1), Height: cosNumber(1) })
    }));
    dictSet(page.dict, "Resources", cosDict({ XObject: cosDict({ First: image, Alias: image }) }));
    const fs = createMemoryFuseFileSystem(), sourceBudget = new PdfMemoryBudget(16 * 1024 * 1024);
    const traversalBudget = new PdfMemoryBudget(outcome === "budget" ? 0 : 16 * 1024 * 1024);
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input.save());
    const source = await PdfFileSource.open(fs, "/in.pdf", { memoryBudget: sourceBudget });
    const document = await PdfRetainedDocument.open(source, { fs, directory: "/scratch", memoryBudget: sourceBudget });
    const controller = new AbortController(), reason = new Error("stop image traversal");
    const parts = pageDisplayParts(document, { fs, directory: "/scratch", memoryBudget: traversalBudget }, 0, true, controller.signal);
    try {
      const held = await document.lookup(image), heldValue = structuredClone(held);
      assert.equal((await parts.next()).value, `page 1: ${page.ref.objectNumber} 0 R\n`);
      if (outcome === "budget") {
        await assert.rejects(parts.next(), /working-memory/);
      } else {
        assert.equal((await parts.next()).value, "  images:\n");
        const suspendedBytes = traversalBudget.liveBytes;
        assert.ok(suspendedBytes > 0);
        assert.equal((await parts.next()).value, "    /");
        await Promise.resolve();
        assert.equal(traversalBudget.liveBytes, suspendedBytes);
        if (outcome === "return") await parts.return(undefined);
        else {
          if (outcome === "cancel") controller.abort(reason);
          const consume = async () => { for await (const part of parts) assert.equal(typeof part, "string"); };
          if (outcome === "cancel") await assert.rejects(consume(), error => error === reason);
          else await consume();
        }
      }
      assert.equal(traversalBudget.liveBytes, 0);
      assert.ok(sourceBudget.liveBytes > 0, "caller-owned document values stay charged");
      assert.deepEqual(held, heldValue);
      assert.deepEqual(await document.lookup(image), heldValue);
    } finally {
      await parts.return(undefined); await document.close(); await source.close();
      assert.equal(sourceBudget.liveBytes, 0);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      await fs.destroy();
    }
  });
}
