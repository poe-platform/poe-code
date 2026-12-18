import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell, ghCommands } from "../src/index.js";

test("bundled gh routes ext search through the injected transport", async () => {
  const fs = createMemoryFuseFileSystem();
  const requests: string[] = [];
  const shell = new Shell({ fs }).use(ghCommands({ http: async request => {
    assert.equal(request.method, "GET");
    requests.push(request.url);
    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
      items: [{ full_name: "acme/gh-needle", description: "Needle", stargazers_count: 1 }],
    })) };
  } }));
  try {
    const result = await shell.exec("gh ext search needle --limit 1");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "acme/gh-needle\tNeedle\t1\n");
    assert.equal(result.stderr, "");
    assert.deepEqual(requests, ["https://api.github.com/search/repositories?q=needle+topic%3Agh-extension&per_page=1"]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
