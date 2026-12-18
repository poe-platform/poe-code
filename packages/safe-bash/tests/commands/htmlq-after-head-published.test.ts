import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncHtmlq, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled htmlq preserves whitespace and metadata between head and body", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  for (const [stdin, argv, expected] of [
    ["<head></head> <body>X</body>", ["html"], "<html><head></head> <body>X</body></html>\n"],
    ["<head></head><meta name=x><body>A", ["html"], '<html><head><meta name="x"></head><body>A</body></html>\n'],
    ["<head></head><title>T</title><body>A", ["head", "-t"], "T\n"],
    ["<body><p>A</p>", ["body"], "<body><p>A</p></body>\n"]
  ] as const) {
    assert.equal(evalSyncHtmlq(new TextEncoder().encode(stdin), argv), expected);
    const result = await shell.exec(`htmlq ${argv.join(" ")}`, { stdin });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  }
});
