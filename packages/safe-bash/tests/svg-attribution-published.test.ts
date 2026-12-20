import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/shell.js";
import { optimizeSvg, svgoCommands } from "../src/commands/graphviz/index.js";

test("bundled SVG optimizer and svgo retain attribution through repeated optimization", async () => {
  const source = '<!-- ordinary --><!--! Artist 2026 --><svg><!--! License --><circle r="4"/><!-- ordinary --></svg>';
  const expected = '<!--! Artist 2026--><svg><!--! License--><circle r="4"/></svg>';
  assert.equal(optimizeSvg(source), expected);
  assert.equal(optimizeSvg(expected), expected);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(svgoCommands());
  try {
    await writeFuseFile(fs, "/input.svg", new TextEncoder().encode(source));
    const result = await shell.exec("svgo input.svg --quiet && svgo input.svg --multipass --quiet");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.svg")), expected);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
