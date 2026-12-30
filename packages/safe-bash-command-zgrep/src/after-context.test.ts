import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createZgrepCommand } from "./index.js";

// Recorded GNU grep 3.11 / gzip 1.12: context output obeys the locale.
for (const option of ["-A1", "-C1"]) {
  for (const locale of ["C.UTF-8", "C"]) {
    for (const compressed of [false, true]) test(`zgrep context ${JSON.stringify({ option, locale, compressed })}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Buffer.from("6869740aff7461696c0a", "hex");
      const bytes = compressed ? gzipSync(input) : input;
      const out: Uint8Array[] = [], err: Uint8Array[] = [];
      try {
        await writeFuseFile(fs, "/data", bytes);
        const result = await createZgrepCommand().execute({
          command: "zgrep", args: [option, "hit", "data"], cwd: "/", env: { LC_ALL: locale }, fs,
          stdin: toByteSource(""), signal: new AbortController().signal,
          stdout: { async write(chunk) { out.push(chunk.slice()); } },
          stderr: { async write(chunk) { err.push(chunk.slice()); } },
        });
        assert.deepEqual(Buffer.concat(out), locale === "C" ? input : Buffer.from("hit\n"));
        assert.equal(Buffer.concat(err).toString(), locale === "C" ? "" : "zgrep: data: binary file matches\n");
        assert.equal(result.exitCode, 0);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/data")), bytes);
      } finally { await fs.destroy(); }
    });
  }
}
