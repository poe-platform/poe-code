import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell, ghCommands } from "../src/index.js";

test("bundled gh refuses success when required checks remain beyond maxItems", async () => {
  const fs = createMemoryFuseFileSystem();
  let requests = 0;
  const shell = new Shell({ fs }).use(ghCommands({
    limits: { maxItems: 1 },
    http: async request => {
      requests++;
      assert.ok(requests <= 2, "must not fetch another check page or poll");
      const data = request.url.endsWith("/graphql")
        ? { data: { repository: { pullRequest: { checks: { nodes: [{ commit: { statusCheckRollup: { contexts: {
          nodes: [{ __typename: "StatusContext", context: "first", state: "SUCCESS", isRequired: true }],
          pageInfo: { hasNextPage: true, endCursor: "next" },
        } } } }] } } } } }
        : { number: 1, node_id: "P1" };
      return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(data)) };
    },
  }));
  try {
    const result = await shell.exec("gh pr checks 1 -R owner/repo --required --watch");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("incomplete") && result.stderr.includes("maxItems"), result.stderr);
    assert.equal(requests, 2);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
