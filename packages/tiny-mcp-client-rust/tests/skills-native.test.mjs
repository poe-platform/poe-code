import assert from "node:assert/strict";
import { test } from "node:test";
import * as native from "../dist/index.js";
import * as reference from "tiny-mcp-client";
import { createHttpServer } from "tiny-http-mcp-server";
import { createHttpServer as createNativeHttpServer } from "tiny-http-mcp-server-rust";

for (const [clientName, api] of [["Rust", native], ["TypeScript", reference]]) {
  for (const [serverName, create] of [["Rust", createNativeHttpServer], ["TypeScript", createHttpServer]]) {
    test(`${clientName} client reads Skills from ${serverName} HTTP server`, async () => {
      const skill = { uri: "skill://%64emo/SKILL.md", frontmatter: { name: "demo", description: "Demo" }, resources: "dynamic" };
      const server = create({ name: "skills", version: "1", enableJsonResponse: true }).skills({
        list: () => ({ skills: [skill], ttlMs: 500, cacheScope: "public" }),
        get: () => ({ skill }),
        readDirectory: () => ({ resources: [{ name: "SKILL.md", uri: skill.uri }] })
      });
      server.resource({ name: "demo", uri: skill.uri }, () => ({ contents: [{ uri: skill.uri, text: "# Demo" }] }));
      const handle = await server.listenHttp();
      const client = new api.McpClient({ clientInfo: { name: "test", version: "1" } });
      const transport = new api.HttpTransport({ url: handle.url });
      try {
        await client.connect(transport);
        assert.deepEqual((await client.listSkills()).skills, [skill]);
        assert.deepEqual((await client.getSkill({ uri: skill.uri })).skill, skill);
        assert.deepEqual((await client.readResourceDirectory({ uri: "skill://%64emo" })).resources, [{ name: "SKILL.md", uri: skill.uri }]);
        assert.equal((await client.readResource({ uri: skill.uri })).contents[0].text, "# Demo");
      } finally { await client.close(); transport.dispose(); await transport.closed; await handle.close(); }
    });
  }
}
