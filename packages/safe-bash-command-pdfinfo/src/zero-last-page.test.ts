import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createPdfinfoCommand, runPdfinfoCli } from "./index.js";

// Complete reports recorded from Poppler 26.12.0 and 24.02.0 (identical bytes).
const bytes = readFileSync(new URL("./fixtures/zero-last-page.pdf", import.meta.url));
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/zero-last-page.json", import.meta.url), "utf8")) as {
  args: string[]; status: number; stdout: string; stderr: string;
}[];

for (const fixture of fixtures) for (const retained of [false, true]) {
  it(`matches native default/zero/positive last-page reports: ${fixture.args.join(" ")} (retained=${retained})`, async () => {
    const expected = [fixture.status, Buffer.from(fixture.stdout), fixture.stderr];
    if (!retained) {
      const result = await runPdfinfoCli(fixture.args, new Map([["in.pdf", bytes]]));
      assert.deepEqual([result.exitCode, Buffer.from(result.stdout), result.stderr], expected);
      return;
    }
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.pdf", bytes);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createPdfinfoCommand().execute({
        command: "pdfinfo", args: fixture.args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
        stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
      });
      assert.deepEqual([result.exitCode, Buffer.concat(stdout), Buffer.concat(stderr).toString()], expected);
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), new Uint8Array(bytes));
    } finally {
      await fs.destroy();
    }
  });
}
