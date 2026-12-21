import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { xmllintCommands as upstreamXmllint } from "../../src/commands/xmllint-wasm/index.js";
import { xmlCommands } from "../../src/commands/xml/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("upstream xmllint replaces the XML command in direct execution and substitutions", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(xmlCommands()).use(printfCommands()).use(upstreamXmllint({ replace: true }));
  try {
    await writeFuseFile(fs, "/page.html", new TextEncoder().encode("<p>Hello &amp; goodbye"));
    const direct = await shell.exec("xmllint --html --xpath 'string(//p)' /page.html");
    assert.deepEqual([direct.exitCode, direct.stdout, direct.stderr], [0, "Hello & goodbye\n", ""]);
    const substituted = await shell.exec("value=\"$(xmllint --html --xpath 'string(//p)' /page.html)\"; printf '%s' \"$value\"");
    assert.deepEqual([substituted.exitCode, substituted.stdout, substituted.stderr], [0, "Hello & goodbye", ""]);
    await writeFuseFile(fs, "/bad.xml", new TextEncoder().encode("<r>"));
    const invalid = await shell.exec("xmllint --noout /bad.xml");
    assert.equal(invalid.exitCode, 4);
    assert.ok(invalid.stderr.includes("parser error"), invalid.stderr);
  } finally { await shell.dispose(); }
});
