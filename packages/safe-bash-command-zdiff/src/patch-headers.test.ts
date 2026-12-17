import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZdiffCommand } from "./index.js";

// Portable zdiff keeps source names instead of GNU gzip 1.12's host pipe/temp names.
// Header syntax and labeled patch bodies follow GNU diffutils 3.10, LC_ALL=C TZ=UTC.
for (const format of ["-u", "-c"]) test(`zdiff ${format} includes timestamps and honors explicit labels`, async t => {
  t.mock.method(Date, "now", () => 1_700_000_000_123);
  const fs = createMemoryFuseFileSystem();
  const old = gzipSync("old\n"), next = gzipSync("new\n");
  try {
    await writeFuseFile(fs, "/old.gz", old);
    await writeFuseFile(fs, "/new.gz", next);
    const run = async (args: string[]) => {
      const carrier = createCommandArguments(args);
      let stdout = "", stderr = "";
      const result = await createZdiffCommand().execute({
        command: "zdiff", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: {},
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      return { exitCode: result.exitCode, stdout, stderr };
    };
    const first = format === "-u" ? "---" : "***", second = format === "-u" ? "+++" : "---";
    const body = format === "-u" ? "@@ -1 +1 @@\n-old\n+new\n"
      : "***************\n*** 1 ****\n! old\n--- 1 ----\n! new\n";
    const timestamp = "\t2023-11-14 22:13:20.123000000 +0000";
    for (const labels of [[], ["--label=BEFORE"], ["--label=BEFORE", "--label=AFTER"]]) {
      assert.deepEqual(await run([format, ...labels, "./old.gz", "new.gz"]), {
        exitCode: 1, stderr: "",
        stdout: `${first} ${labels.length ? "BEFORE" : "./old.gz" + timestamp}\n${second} ${labels.length === 2 ? "AFTER" : "new.gz" + timestamp}\n${body}`,
      });
    }
    assert.deepEqual(await run([format, "old.gz", "old.gz"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/old.gz"), new Uint8Array(old));
    assert.deepEqual(await readFuseFile(fs, "/new.gz"), new Uint8Array(next));
  } finally { await fs.destroy(); }
});
