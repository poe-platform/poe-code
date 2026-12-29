import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "../dist/index.js";
import { createServer as referenceCreateServer } from "tiny-stdio-mcp-server";

const modernMetadata = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {}
};

test("initialize preserves optional instructions across sessions and repeated negotiation", async () => {
  for (const instructions of [undefined, "", "Use the artwork workspace. 🦊\ud800"]) {
    const options = { name: "instructions", version: "1", instructions };
    const native = createServer(options).createMessageSession();
    const reference = referenceCreateServer(options).createMessageSession();
    try {
      for (const protocolVersion of ["2025-03-26", "2025-11-25"]) {
        const actual = await native.handleMessage("initialize", { protocolVersion });
        assert.deepEqual(actual, await reference.handleMessage("initialize", { protocolVersion }));
        assert.equal(Object.hasOwn(actual.result, "instructions"), instructions !== undefined);
        assert.equal(actual.result.instructions, instructions);
      }
    } finally {
      native.close();
      reference.close();
    }
  }
});

test("tool extension metadata is snapshotted and propagated through legacy and modern discovery", async () => {
  for (const modern of [false, true]) {
    const results = [];
    for (const factory of [createServer, referenceCreateServer]) {
      const server = factory({ name: "metadata", version: "1" });
      const session = server.createMessageSession();
      const metadata = {
        "openai/fileParams": ["artwork"],
        securitySchemes: [{ type: "oauth2", scopes: ["cricut"] }],
        ui: { resourceUri: "ui://preview" }
      };
      const expected = structuredClone(metadata);
      server.registerTool({ name: "upload", inputSchema: { type: "object" }, _meta: metadata }, () => "done");
      metadata["openai/fileParams"].push("late");
      metadata.ui.resourceUri = "ui://mutated";
      try {
        if (!modern) await session.handleMessage("initialize", { protocolVersion: "2025-11-25" });
        const params = modern ? { _meta: modernMetadata } : undefined;
        const first = await session.handleMessage("tools/list", params);
        assert.deepEqual(first.result.tools[0]._meta, expected);
        first.result.tools[0]._meta.securitySchemes[0].scopes.push("late");
        const next = await session.handleMessage("tools/list", params);
        assert.deepEqual(next.result.tools[0]._meta, expected);
        results.push(next);
      } finally {
        session.close();
      }
    }
    assert.deepEqual(results[0], results[1]);
  }
});
