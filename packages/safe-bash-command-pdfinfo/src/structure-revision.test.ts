import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createPdfinfoCommand, runPdfinfoCli } from "./index.js";

const input = readFileSync(new URL("./fixtures/structure-role-attributes.pdf", import.meta.url));

for (const revision of ["positive", "zero", "absent"]) {
  // Keep offsets intact in the literal fixture's cross-reference table.
  const bytes = revision === "positive" ? input : Buffer.from(input.toString().replace("/R 2", revision === "zero" ? "/R 0" : "    "));
  // Positive report recorded from Poppler 26.12; zero/absent omit the revision.
  const stdout = `Document\n  P${revision === "positive" ? " r2" : ""} (block):\n` +
    "     /Placement /Block\n     /WritingMode /LrTb\n     /SpaceBefore 3\n";
  for (const retained of [false, true]) {
    it(`prints ${revision} structure revision (retained=${retained})`, async () => {
      const args = ["-struct", "in.pdf"], expected = { exitCode: 0, stdout, stderr: "" };
      const original = Uint8Array.from(bytes), sentinel = new TextEncoder().encode("KEEP");
      if (!retained) {
        const files = new Map([["in.pdf", bytes], ["sentinel", sentinel]]);
        assert.deepEqual(await runPdfinfoCli(args, files), expected);
        assert.deepEqual(new Uint8Array(files.get("in.pdf")!), original);
        assert.deepEqual(files.get("sentinel"), sentinel);
        return;
      }
      const fs = createMemoryFuseFileSystem();
      let output = "", stderr = "", live = 0, reservations = 0;
      try {
        await writeFuseFile(fs, "/in.pdf", bytes);
        await writeFuseFile(fs, "/sentinel", sentinel);
        const result = await createPdfinfoCommand().execute({
          command: "pdfinfo", args, cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
          memoryBudget: { reserve(size) {
            assert.ok(size <= 8 * 1024 * 1024 - live);
            live += size; reservations++;
            return () => { live -= size; assert.ok(live >= 0); };
          } },
        });
        assert.deepEqual({ ...result, stdout: output, stderr }, expected);
        assert.equal(live, 0); assert.ok(reservations > 0);
        assert.deepEqual(await readFuseFile(fs, "/in.pdf"), original);
        assert.deepEqual(await readFuseFile(fs, "/sentinel"), sentinel);
      } finally { await fs.destroy(); }
    });
  }
}
