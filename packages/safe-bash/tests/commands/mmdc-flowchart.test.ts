import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { mmdcCommands, renderMermaidSvg } from "../../src/commands/mmdc/index.js";

test("the installed mmdc renders modern shapes and local subgraph directions through the shell", async () => {
  const source = 'flowchart LR\nsubgraph s\ndirection TB\nA@{ shape: doc, label: "Report" } --> B@{ shape: database }\nend';
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(mmdcCommands());
  try {
    await writeFuseFile(fs, "/diagram.mmd", new TextEncoder().encode(source));
    const result = await shell.exec("mmdc -i /diagram.mmd -o /diagram.svg -q");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const svg = new TextDecoder().decode(await readFuseFile(fs, "/diagram.svg"));
    assert.equal(svg, renderMermaidSvg(source).svg);
    assert.ok(svg.includes("Report"));
  } finally {
    await shell.dispose();
  }
});
