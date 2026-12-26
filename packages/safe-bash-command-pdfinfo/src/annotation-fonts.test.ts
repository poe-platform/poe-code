import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createPdffontsCommand, runPdffontsCli, runPdffontsCliSync } from "./index.js";

// Recorded Poppler 26.12 output: only the selected normal appearance's Courier 3.
for (const fixture of ["font-annot-states", "font-annot-rollover-down"]) {
  for (const route of ["command", "buffered", "sync"]) {
    it(`selects the normal annotation appearance in ${fixture} (${route})`, async () => {
      const bytes = await readFile(new URL(`./fixtures/appearances/${fixture}.pdf`, import.meta.url));
      const stdout = await readFile(new URL("./fixtures/appearances/pdffonts.txt", import.meta.url), "utf8");
      const expected = { exitCode: 0, stdout, stderr: "" };
      const args = ["-f", "1", "-l", "1", "/a.pdf"];
      if (route === "command") {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/a.pdf", bytes);
        let stdout = "", stderr = "";
        const result = await createPdffontsCommand().execute({
          command: "pdffonts", args, cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        });
        assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, expected);
        assert.deepEqual(await readFuseFile(fs, "/a.pdf"), new Uint8Array(bytes));
        assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
      } else {
        const files = new Map([["/a.pdf", bytes]]);
        assert.deepEqual(route === "sync" ? runPdffontsCliSync(args, files) : await runPdffontsCli(args, files), expected);
      }
    });
  }
}
