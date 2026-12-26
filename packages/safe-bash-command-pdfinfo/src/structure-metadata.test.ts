import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createPdfinfoCommand, inspectPdfBytes, runPdfinfoCli } from "./index.js";

const fixture = readFileSync(new URL("./fixtures/structure-actual-alt.pdf", import.meta.url));

// Equal-length child edits preserve the fixture's xref offsets.
for (const child of ["1", "2", "/"]) {
  const input = Buffer.from(fixture.toString().replace("/K 1 >>", `/K ${child} >>`));
  for (const route of ["buffered", "cli", "retained"]) {
    it(`reports known empty MCIDs without metadata or unknown content (${route}, child=${child})`, async () => {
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
      // Compare content rows independently of version-specific Alt headers.
      const content = stdout.split("\n").filter(line => line.trimStart().startsWith('"'));
      assert.deepEqual(content, child === "1" ? ['    "Visible"', '    ""'] : ['    "Visible"']);
    });
  }
}

const expected = 'Document\n  P (block)\n    "Visible"\n  Figure\n    ""\n';
for (const limit of [expected.length, expected.length - 1]) {
  it(`counts empty structure rows against the output limit (${limit})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const failure = new Error("output limit reached");
    let written = 0, live = 0;
    try {
      await writeFuseFile(fs, "/in.pdf", fixture);
      await writeFuseFile(fs, "/sentinel", new TextEncoder().encode("KEEP"));
      const result = createPdfinfoCommand().execute({
        command: "pdfinfo", args: ["-struct-text", "in.pdf"], cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) {
          if (written + chunk.length > limit) throw failure;
          written += chunk.length;
        } },
        stderr: { async write() { assert.fail("unexpected diagnostic"); } },
        memoryBudget: { reserve(size) { live += size; return () => { live -= size; }; } },
      });
      if (limit === expected.length) {
        assert.equal((await result).exitCode, 0);
        assert.equal(written, limit);
      } else await assert.rejects(async () => await result, error => error === failure);
      assert.equal(live, 0);
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), new Uint8Array(fixture));
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/sentinel")), "KEEP");
      assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
    } finally { await fs.destroy(); }
  });
}
