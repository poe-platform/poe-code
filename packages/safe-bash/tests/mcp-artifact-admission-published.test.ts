import assert from "node:assert/strict";
import test from "node:test";
import { generateRemoteMcpArtifact } from "safe-bash-command-mcp";

test("bundled MCP admits both artifact formats before hashing", async t => {
  const configuration = { version: 1, servers: [] };
  const generated = await generateRemoteMcpArtifact(configuration);
  const maxArtifactBytes = Math.max(Buffer.byteLength(generated.json), Buffer.byteLength(generated.module));
  assert.deepEqual(await generateRemoteMcpArtifact(configuration, { maxArtifactBytes }), generated);
  const digest = t.mock.method(crypto.subtle, "digest");
  await assert.rejects(generateRemoteMcpArtifact(configuration, { maxArtifactBytes: maxArtifactBytes - 1 }),
    { message: "MCP artifact byte limit exceeded" });
  assert.equal(digest.mock.callCount(), 0);
});

test("bundled MCP rejects known oversized artifacts before discovery", async t => {
  const fetch = t.mock.fn(async () => { throw new Error("unexpected discovery"); });
  await assert.rejects(generateRemoteMcpArtifact({ version: 1, servers: [
    { name: "remote", url: "https://example.test/mcp" }
  ] }, { maxArtifactBytes: 1, schema: { fetch } }), { message: "MCP artifact byte limit exceeded" });
  assert.equal(fetch.mock.callCount(), 0);
});
