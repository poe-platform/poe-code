import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createPdffontsCommand, runPdffontsCli, runPdffontsCliSync } from "./index.js";

// Recorded Poppler 26.12 table, retaining our subset=yes flag without host substitution.
// The PDF includes escaped name bytes, distinct Courier objects, and a shared alias.
for (const route of ["public", "buffered", "sync"]) {
  it(`preserves full decoded font names and object identity through ${route}`, async () => {
    const bytes = await readFile(new URL("./fixtures/pdffonts-long-name.pdf", import.meta.url));
    const expected = await readFile(new URL("./fixtures/pdffonts-long-name.txt", import.meta.url), "utf8");
    const args = ["/a.pdf"];
    let output;
    if (route === "public") {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/tmp");
      await writeFuseFile(fs, "/a.pdf", bytes);
      const sentinel = new TextEncoder().encode("preserve this output\n");
      await writeFuseFile(fs, "/out.txt", sentinel);
      let stdout = "", stderr = "";
      const result = await createPdffontsCommand().execute({
        command: "pdffonts", args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      });
      output = { exitCode: result.exitCode, stdout, stderr };
      assert.deepEqual(await readFuseFile(fs, "/a.pdf"), new Uint8Array(bytes));
      assert.deepEqual(await readFuseFile(fs, "/out.txt"), sentinel);
    } else {
      const files = new Map([["/a.pdf", bytes]]);
      output = route === "sync" ? runPdffontsCliSync(args, files) : await runPdffontsCli(args, files);
    }
    assert.equal(output.exitCode, 0);
    assert.equal(output.stderr, "");
    assert.equal(output.stdout, expected);
  });
}
