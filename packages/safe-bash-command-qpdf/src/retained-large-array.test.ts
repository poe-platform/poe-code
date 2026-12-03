import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosNumber, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand } from "./index.js";

for (const args of [["--check", "in.pdf"], ["in.pdf", "out.pdf"]]) {
  it(`accepts large retained arrays: ${args.join(" ")}`, async t => {
    // Exercise parsing and backing without thousands of real scheduling delays.
    t.mock.method(globalThis, "setTimeout", (callback: () => void) => { queueMicrotask(callback); return 0; });
    const doc = PdfDocument.create(); doc.addPage([100, 200]);
    const tree = doc.cos.allocateObject(cosDict({ Nums: cosArray(Array.from({ length: 65538 }, (_, index) => cosNumber(index))) }));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "ParentTree", tree);
    const input = doc.save();
    const fs = createMemoryFileSystem(); await fs.mkdir("/scratch"); await fs.writeFile("/in.pdf", input);
    await fs.writeFile("/out.pdf", new TextEncoder().encode("original"));
    const guarded = new Proxy(fs, { get(target, key) {
      if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
      if (key === "openReadFile") return async (...params: Parameters<typeof fs.openReadFile>) => {
        const handle = await fs.openReadFile(...params);
        return { ...handle, async read(...range: Parameters<typeof handle.read>) {
          assert.ok(range[1] <= 65536); return handle.read(...range);
        } };
      };
      const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
    } });
    const carrier = createCommandArguments(args);
    const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier,
      cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
      stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await fs.readFile("/in.pdf"), input);
    if (args[1] === "out.pdf") assert.equal(PdfDocument.load(await fs.readFile("/out.pdf")).getPageCount(), 1);
    assert.deepEqual(await fs.readdir("/scratch"), []);
  });
}
