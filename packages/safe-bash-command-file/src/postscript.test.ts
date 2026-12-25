import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { run } from "./helpers.js";

// Description and MIME recorded with file/libmagic 5.45.
const bytes = new TextEncoder().encode("%!PS-Adobe-3.0\n%%Pages: 0\n%%EOF\n");

test("file identifies PostScript from extensionless files and stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", bytes);
  for (const [args, expected] of [
    [["-b"], "PostScript document text conforming DSC level 3.0"],
    [["-bi"], "application/postscript; charset=us-ascii"],
    [["-b", "--mime-type"], "application/postscript"],
    [["-b", "--mime-encoding"], "us-ascii"],
    [["-bi", "-e", "soft"], "text/plain; charset=us-ascii"],
    [["-b", "--mime-type", "-P", "bytes=13"], "text/plain"],
  ] as const) {
    for (const path of ["/a", "-"]) {
      const result = await run([...args, path], {}, { fs, stdin: toByteSource(bytes) });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected + "\n", `${args.join(" ")} ${path}`);
    }
  }
});
