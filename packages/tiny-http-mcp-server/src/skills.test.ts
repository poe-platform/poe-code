import "../vitest.setup.js";
import { expect, it } from "vitest";
import { McpClient, HttpTransport } from "tiny-mcp-client";
import { createHttpServer } from "./index.js";

it("serves Skills discovery, manifests, directories and file contents over HTTP", async () => {
  const skill = { uri: "skill://demo/SKILL.md", frontmatter: { name: "demo", description: "Demo" }, resources: "dynamic" as const };
  const server = createHttpServer({ name: "skills", version: "1", enableJsonResponse: true }).skills({
    list: () => ({ skills: [skill], ttlMs: 500, cacheScope: "public" }),
    get: () => ({ skill }),
    readDirectory: () => ({ resources: [{ uri: skill.uri, name: "SKILL.md", mimeType: "text/markdown" }] })
  });
  server.resource({ uri: skill.uri, name: "demo", mimeType: "text/markdown" }, () => ({ contents: [{ uri: skill.uri, text: "# Demo" }] }));
  const handle = await server.listenHttp();
  const client = new McpClient({ clientInfo: { name: "skills-test", version: "1" } });
  const transport = new HttpTransport({ url: handle.url });
  try {
    const connection = await client.connect(transport);
    expect(connection.capabilities.extensions).toMatchObject({ "io.modelcontextprotocol/skills": { directoryRead: true } });
    expect(await client.listSkills()).toMatchObject({ skills: [skill], ttlMs: 500, cacheScope: "public" });
    expect(await client.getSkill({ uri: skill.uri })).toMatchObject({ skill });
    expect(await client.readResourceDirectory({ uri: "skill://demo" })).toMatchObject({ resources: [{ uri: skill.uri }] });
    expect(await client.readResource({ uri: skill.uri })).toMatchObject({ contents: [{ text: "# Demo" }] });
  } finally { await client.close(); transport.dispose(); await transport.closed; await handle.close(); }
});
