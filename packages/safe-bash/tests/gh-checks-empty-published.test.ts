import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell, ghCommands } from "../src/index.js";

test("bundled gh propagates empty-check failures and completed success through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  let complete = false;
  let requests = 0;
  const shell = new Shell({ fs }).use(ghCommands({
    limits: { maxItems: 1, maxHttpRequests: 2 },
    http: async request => {
      requests++;
      const data = request.url.endsWith("/graphql")
        ? { data: { repository: { pullRequest: { checks: { nodes: [{ commit: { statusCheckRollup: { contexts: {
          nodes: complete ? [{ __typename: "CheckRun", name: "CI", status: "COMPLETED", conclusion: "SUCCESS" }] : [],
          pageInfo: { hasNextPage: false },
        } } } }] } } } } }
        : { number: 1, node_id: "P1", head: { ref: "feature" } };
      return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(data)) };
    },
  }));
  try {
    const empty = await shell.exec("gh pr checks 1 -R owner/repo --watch");
    assert.equal(empty.exitCode, 1);
    assert.equal(empty.stdout, "");
    assert.equal(empty.stderr, "gh: no checks reported on the 'feature' branch\n");
    assert.equal(requests, 2);
    complete = true;
    const success = await shell.exec("gh pr checks 1 -R owner/repo --watch");
    assert.equal(success.exitCode, 0, success.stderr);
    assert.equal(success.stdout, "CI\tpass\t\n");
    assert.equal(success.stderr, "");
    assert.equal(requests, 4);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
