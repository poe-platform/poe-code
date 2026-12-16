import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { ghCommands } from "../src/commands/gh/index.js";

test("bundled gh browse uses the supplied browser callback and honors --no-browser", async () => {
  const fs = createMemoryFuseFileSystem();
  const opened: string[] = [];
  const shell = new Shell({ fs }).use(ghCommands({
    http: async () => ({ status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
      html_url: "https://github.com/owner/repo",
    })) }),
    openBrowser: async url => { opened.push(url); },
  }));
  try {
    const result = await shell.exec("gh browse --settings -R owner/repo");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "https://github.com/owner/repo/settings\n");
    assert.equal(result.stderr, "");
    assert.deepEqual(opened, ["https://github.com/owner/repo/settings"]);
    const printed = await shell.exec("gh browse --no-browser -R owner/repo");
    assert.equal(printed.exitCode, 0, printed.stderr);
    assert.equal(printed.stdout, "https://github.com/owner/repo\n");
    assert.equal(printed.stderr, "");
    assert.deepEqual(opened, ["https://github.com/owner/repo/settings"]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
