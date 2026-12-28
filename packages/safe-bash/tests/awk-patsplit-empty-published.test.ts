import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell, awkCommands } from "../src/index.js";

test("bundled awk clears patsplit destinations for empty input through shell redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands());
  try {
    const result = await shell.exec(`awk 'BEGIN {
      n=patsplit("",a,/[a-z]+/,s)
      print n,length(a),length(s),(0 in s)
      patsplit("--ab12cd!",a,/[a-z]+/,s)
      n=patsplit("",a,/[a-z]+/,s)
      print n,length(a),length(s),(0 in s)
      n=patsplit("123",a,/[a-z]+/,s)
      print n,length(a),length(s),s[0]
    }' > /result`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/result")),
      "0 0 0 0\n0 0 0 0\n0 0 1 123\n");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
