import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosDict, cosName, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand } from "./index.js";

for (const flags of [[], ["-raw"], ["-layout"], ["-bbox"], ["-tsv"], ["-htmlmeta"], ["-urls"]]) for (const cancel of [false, true]) {
  test(`retained text releases decoded content before settling (${flags.join(" ")}, cancel=${cancel})`, async () => {
    const content = new TextEncoder().encode("BT /F1 12 Tf 10 20 Td (hello) Tj ET");
    const document = PdfDocument.create(), page = document.addPage();
    dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F1: cosDict({
      Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"),
    }) }) }));
    dictSet(page.pageDict, "Contents", document.cos.allocateObject(cosStream(content)));
    const input = document.save(), sentinel = new TextEncoder().encode("QA destination sentinel");
    const fs = createMemoryFileSystem();
    await fs.mkdir("/scratch");
    await fs.writeFile("/input.pdf", input);
    await fs.writeFile("/output.txt", sentinel);
    await fs.writeFile("/scratch/unrelated", sentinel);
    const controller = new AbortController(), reason = new Error("cancel decoded content");
    let decodedReads = 0, closed = false;
    const guarded = new Proxy(fs, { get(target, key) {
      if (key === "openReadFile") return async (...args: Parameters<NonNullable<typeof fs.openReadFile>>) => {
        const handle = await fs.openReadFile!(...args);
        if (!args[0].startsWith("/scratch/.pdf-") || (await handle.stat()).size !== content.length) return handle;
        return {
          stat: handle.stat.bind(handle),
          async read(...values: Parameters<typeof handle.read>) {
            const bytes = await handle.read(...values); decodedReads++;
            if (cancel) {
              controller.abort(reason);
              await new Promise<void>(resolve => setImmediate(resolve));
            }
            return bytes;
          },
          async close() { await handle.close(); closed = true; },
        };
      };
      const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
    } });
    const carrier = createCommandArguments([...flags, "/input.pdf", "/output.txt"]);
    const work = createPdftotextCommand().execute({
      command: "pdftotext", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
      signal: controller.signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write() {} },
    });
    if (cancel) await assert.rejects(async () => await work, error => error === reason);
    else assert.equal((await work).exitCode, 0);
    assert.ok(decodedReads > 0);
    assert.equal(closed, true);
    assert.deepEqual(await fs.readdir("/scratch"), [{ name: "unrelated", type: "file" }]);
    assert.deepEqual(await fs.readFile("/scratch/unrelated"), sentinel);
    assert.deepEqual(await fs.readFile("/input.pdf"), input);
    if (cancel) assert.deepEqual(await fs.readFile("/output.txt"), sentinel);
    else assert.match(new TextDecoder().decode(await fs.readFile("/output.txt")), /hello/);
  });
}
