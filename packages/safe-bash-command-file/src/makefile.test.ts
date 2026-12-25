import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { run } from "./helpers.js";

test("file recognizes Makefile content from a path and stdin", async () => {
  // Recorded file/libmagic 5.45 output, LC_ALL=C, TZ=UTC.
  const bytes = Buffer.from("all:\n\techo hi\n");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", bytes);
  for (const input of ["a", "-"]) {
    for (const [args, expected] of [
      [["-b"], "makefile script, ASCII text\n"],
      [["-bi"], "text/x-makefile; charset=us-ascii\n"],
      [["-b", "--mime-type"], "text/x-makefile\n"],
      [["-b", "--mime-encoding"], "us-ascii\n"],
      [["-bi", "-e", "soft"], "text/plain; charset=us-ascii\n"],
    ] as const) {
      const result = await run([...args, input], {}, { fs, stdin: toByteSource(bytes) });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, expected, `${args.join(" ")} ${input}`);
      assert.equal(result.stderr, "");
    }
  }
});
