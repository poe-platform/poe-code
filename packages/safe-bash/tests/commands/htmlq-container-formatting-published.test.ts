import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncHtmlq, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled htmlq isolates formatting inside embedded containers", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  for (const name of ["object", "applet", "marquee"]) {
    const stdin = `<i><${name}><b>A</${name}>B`;
    const expected = `<body><i><${name}><b>A</b></${name}>B</i></body>\n`;
    assert.equal(evalSyncHtmlq(new TextEncoder().encode(stdin), ["body"]), expected);
    const result = await shell.exec("htmlq body", { stdin });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  }
});
