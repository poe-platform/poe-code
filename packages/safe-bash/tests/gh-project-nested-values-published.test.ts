import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell, ghCommands } from "../src/index.js";

test("bundled gh completes nested project fields or fails without partial JSON", async () => {
  for (const maxItems of [11, 10]) {
    const fs = createMemoryFuseFileSystem();
    let requests = 0;
    const shell = new Shell({ fs }).use(ghCommands({
      limits: { maxItems, maxHttpRequests: 4 },
      http: async request => {
        requests++;
        const { query, variables } = JSON.parse(new TextDecoder().decode(request.body));
        let data;
        if (query.includes("ProjectOwner")) data = { owner: { id: "O1", __typename: "User", login: "owner" } };
        else if (query.includes("ProjectByNumber")) data = { owner: { projectV2: { id: "P1" } } };
        else if (query.includes("ProjectFieldValue")) {
          assert.deepEqual(variables, { id: "I1", name: "Labels", first: 1, after: "next" });
          data = { node: { fieldValueByName: { labels: { nodes: [{ name: "label11" }], pageInfo: { hasNextPage: false } } } } };
        } else {
          assert.equal(variables.first, 1);
          const value = { __typename: "ProjectV2ItemFieldLabelValue", field: { name: "Labels" }, labels: {
            nodes: Array.from({ length: 10 }, (_, i) => ({ name: `label${i + 1}` })), pageInfo: { hasNextPage: true, endCursor: "next" },
          } };
          data = { node: { items: { totalCount: 5, pageInfo: { hasNextPage: false }, nodes: [{ id: "I1", content: null, fieldValues: { nodes: [value], pageInfo: { hasNextPage: false } } }] } } };
        }
        return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ data })) };
      },
    }));
    try {
      const result = await shell.exec("gh project item-list 1 --owner owner --limit 1 --format json");
      if (maxItems === 11) {
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(JSON.parse(result.stdout), { items: [{ id: "I1", content: null, labels: Array.from({ length: 11 }, (_, i) => `label${i + 1}`) }], totalCount: 5 });
        assert.equal(requests, 4);
      } else {
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "gh: gh item limit exceeded\n");
        assert.equal(requests, 3);
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  }
});
