import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { tacCommands } from "../../src/commands/tac/index.js";

// GNU tac 9.4: a* splits the two bytes of é even in C.UTF-8. Dot consumes
// the complete character in C.UTF-8, and individual bytes in C.
for (const locale of ["C", "C.UTF-8"]) {
  for (const separator of ["a*", "."]) {
    for (const before of [false, true]) {
      for (const operand of ["/input", "< /input"]) {
        test(`published tac ${locale} ${separator} before=${before} ${operand}`, async t => {
          const fs = createMemoryFuseFileSystem();
          const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: locale } }).use(tacCommands());
          t.after(() => shell.dispose());
          await writeFuseFile(fs, "/input", Uint8Array.of(0xc3, 0xa9));
          const result = await shell.exec(`tac -r ${before ? "-b" : ""} -s '${separator}' ${operand} > /output`);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, "");
          assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString("hex"),
            separator === "." && locale === "C.UTF-8" ? "c3a9" : "a9c3");
        });
      }
    }
  }
}
