import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, parseXml } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { xqCommands } from "../../src/commands/xq/index.js";

for (const flag of ["-x", "-xi"]) test(`published xq ${flag} constructs namespace declarations through the shell`, async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(xqCommands());
  try {
    await writeFuseFile(fs, "/a.xml", new TextEncoder().encode("<r/>"));
    const result = await shell.exec(`xq ${flag} '{"r":{"@xmlns":{"":"urn:r","π":"urn:pi?a=1&b=2"},"π:value":"ok"}}' /a.xml`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const file = new TextDecoder().decode(await readFuseFile(fs, "/a.xml"));
    if (flag === "-xi") assert.equal(result.stdout, "");
    else assert.equal(file, "<r/>");
    const root = parseXml(flag === "-xi" ? file : result.stdout);
    assert.equal(root.namespace, "urn:r");
    assert.equal(root.localName, "r");
    assert.equal(root.children[0]?.namespace, "urn:pi?a=1&b=2");
    assert.equal(root.children[0]?.localName, "value");
    assert.equal(root.children[0]?.text, "ok");
  } finally { await shell.dispose(); await fs.destroy(); }
});
