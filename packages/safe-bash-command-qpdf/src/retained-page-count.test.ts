import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosNumber, cosStream } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand } from "./index.js";

for (const extra of [[], ["--show-encryption"]]) {
  it(`counts pages without scanning unrelated objects ${extra.join(" ")}`, async () => {
    const doc = PdfDocument.create(); doc.addPage();
    doc.cos.allocateObject(cosArray(Array.from({ length: 8192 }, (_, i) => cosNumber(i))));
    doc.cos.allocateObject(cosStream(new Uint8Array(1024 * 1024), { compress: false }));
    const input = doc.save();
    const fs = createMemoryFileSystem(); await fs.mkdir("/scratch"); await fs.writeFile("/in.pdf", input);
    let requested = 0;
    const guarded = new Proxy(fs, { get(target, key) {
      if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
      if (key === "openReadFile") return async (...params: Parameters<typeof fs.openReadFile>) => {
        const handle = await fs.openReadFile(...params);
        return { ...handle, async read(...range: Parameters<typeof handle.read>) {
          requested += range[1];
          assert.ok(requested < 1024 * 1024, `Page counting requested ${requested} bytes`);
          return handle.read(...range);
        } };
      };
      const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
    } });
    const carrier = createCommandArguments(["--show-npages", ...extra, "/in.pdf"]);
    const stdout: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier,
      cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
      stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(stdout).toString(), "1\n" + (extra.length ? "File is not encrypted\n" : ""));
    assert.deepEqual(await fs.readFile("/in.pdf"), input);
    assert.deepEqual(await fs.readdir("/scratch"), []);
  });
}
