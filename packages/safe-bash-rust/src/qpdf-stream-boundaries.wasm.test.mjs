import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

const { cases } = JSON.parse(readFileSync(new URL("../../safe-bash-command-qpdf/src/fixtures/stream-boundaries.json", import.meta.url), "utf8"));

for (const [name, fixture] of Object.entries(cases)) test(`qpdf preserves native stream boundaries through raw and rewritten outputs: ${name}`, async () => {
  const input = Buffer.from(fixture.pdf, "base64"), expected = Buffer.from(fixture.stream, "hex");
  const shell = await createRustWasmBash({ forceNative: true, cwd: "/", files: { "/in.pdf": input } });
  try {
    for (const flags of ["--check", "--show-object=4", "--show-object=4 --raw-stream-data", "-", "--pages . 1 -- -"]) {
      const result = await shell.exec(`qpdf in.pdf ${flags}`);
      assert.equal(result.exitCode, fixture.status, result.stderr);
      assert.equal(shell._companion, null);
      if (fixture.status === 3) assert.ok(result.stderr.includes("Recovered stream length"));
      else assert.equal(result.stderr, "");
      if (flags.includes("--raw-stream-data")) assert.deepEqual(Buffer.from(result.stdoutBytes), expected);
      if (flags.endsWith("-")) {
        await writeFuseFile(shell.fs, "/out.pdf", result.stdoutBytes);
        const pages = await shell.exec("qpdf out.pdf --show-pages");
        assert.equal(pages.exitCode, 0, pages.stderr);
        const id = pages.stdout.split("content:\n")[1].trim().split(" ")[0];
        const stream = await shell.exec(`qpdf out.pdf --show-object=${id} --filtered-stream-data`);
        assert.deepEqual([stream.exitCode, stream.stderr, Buffer.from(stream.stdoutBytes)], [0, "", expected]);
      }
      assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(input));
    }
  } finally { await shell.dispose(); }
});
