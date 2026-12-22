import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { awkCommands } from "../../src/commands/awk/index.js";

test("published awk exposes capture positions and whitespace separator boundaries", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands());
  try {
    const result = await shell.exec(`awk 'BEGIN {
      SUBSEP=":";
      print match("xaa", /a(a)/, a),a[0],a[0,"start"],a[0,"length"],a[1],a[1,"start"],a[1,"length"];
      print match("z", /a/, a),RSTART,RLENGTH,length(a);
      print split(" a b ",a," ",s),length(s),"<"s[0]">","<"s[1]">","<"s[2]">";
      print split("a,b",a,",",s),length(s),s[1],(0 in s),(2 in s);
      match("aa", /(a|aa)(a?)/, a); print a[1],a[1,"start"],a[1,"length"],a[2],a[2,"start"],a[2,"length"];
    }'`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "2 aa 2 2 a 3 1\n0 0 -1 0\n2 3 < > < > < >\n2 1 , 0 0\na 1 1 a 2 1\n");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
