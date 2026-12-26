import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createPdfinfoCommand, inspectPdfBytes, runPdfinfoCli } from "./index.js";

const input = readFileSync(new URL("./fixtures/structure-actual-alt.pdf", import.meta.url));

for (const route of ["buffered", "cli", "retained"]) {
  it(`keeps element ActualText and Alt out of structure content (${route})`, async () => {
    const args = ["-struct-text", "in.pdf"];
    const original = Uint8Array.from(input), sentinel = new TextEncoder().encode("KEEP");
    let stdout = "", stderr = "", exitCode: number;
    if (route === "buffered") {
      ({ stdout, stderr, exitCode } = inspectPdfBytes(input, args));
    } else if (route === "cli") {
      const files = new Map([["in.pdf", input], ["sentinel", sentinel]]);
      ({ stdout, stderr, exitCode } = await runPdfinfoCli(args, files));
      assert.deepEqual(files.get("sentinel"), sentinel);
      assert.deepEqual(new Uint8Array(files.get("in.pdf")!), original);
    } else {
      const fs = createMemoryFuseFileSystem();
      let live = 0, reservations = 0;
      try {
        await writeFuseFile(fs, "/in.pdf", input);
        await writeFuseFile(fs, "/sentinel", sentinel);
        ({ exitCode } = await createPdfinfoCommand().execute({
          command: "pdfinfo", args, cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
          memoryBudget: { reserve(size) {
            assert.ok(size <= 8 * 1024 * 1024 - live);
            live += size; reservations++;
            return () => { live -= size; assert.ok(live >= 0); };
          } },
        }));
        assert.equal(live, 0); assert.ok(reservations > 0);
        assert.deepEqual(await readFuseFile(fs, "/in.pdf"), original);
        assert.deepEqual(await readFuseFile(fs, "/sentinel"), sentinel);
        assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
      } finally { await fs.destroy(); }
    }
    assert.equal(exitCode, 0);
    assert.equal(stderr, "");
    assert.deepEqual(new Uint8Array(input), original);
    // Poppler 26.12: Document\n  P (block)\n    "Visible"\n  Figure ["Figure description"]\n    ""\n
    // Alt headers and empty MCID rows vary independently; compare nonempty content rows.
    const content = stdout.split("\n").map(line => line.trimStart())
      .filter(line => line.startsWith('"') && line !== '""');
    assert.deepEqual(content, ['"Visible"']);
  });
}
