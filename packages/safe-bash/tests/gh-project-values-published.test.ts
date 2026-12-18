import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell, ghCommands } from "../src/index.js";

test("bundled gh rejects oversized project field pages and emits exactly fitting items", async () => {
  const fs = createMemoryFuseFileSystem();
  let overflow = true;
  const shell = new Shell({ fs }).use(ghCommands({
    limits: { maxItems: 1, maxHttpRequests: 3 },
    http: async request => {
      const { query } = JSON.parse(new TextDecoder().decode(request.body));
      const value = { __typename: "ProjectV2ItemFieldTextValue", text: "Ready", field: { id: "F1", name: "Status" } };
      const data = query.includes("ProjectOwner") ? { owner: { id: "O1", __typename: "User", login: "owner" } }
        : query.includes("ProjectByNumber") ? { owner: { projectV2: { id: "P1" } } }
          : { node: { items: { totalCount: 1, pageInfo: { hasNextPage: false }, nodes: [{
            id: "I1", content: null, fieldValues: { nodes: overflow ? [value, value] : [value], pageInfo: { hasNextPage: false } },
          }] } } };
      return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ data })) };
    },
  }));
  try {
    const rejected = await shell.exec("gh project item-list 1 --owner owner --format json");
    assert.equal(rejected.exitCode, 1);
    assert.equal(rejected.stdout, "");
    assert.equal(rejected.stderr, "gh: gh item limit exceeded\n");
    overflow = false;
    const accepted = await shell.exec("gh project item-list 1 --owner owner --format json");
    assert.equal(accepted.exitCode, 0, accepted.stderr);
    assert.deepEqual(JSON.parse(accepted.stdout), { items: [{ id: "I1", content: null, status: "Ready" }], totalCount: 1 });
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
