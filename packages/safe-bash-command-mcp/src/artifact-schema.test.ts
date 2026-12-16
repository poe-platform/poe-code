import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import type { Tool } from "tiny-mcp-client";
import { generateRemoteMcpArtifact, parseRemoteMcpArtifact, remoteMcpArtifactPlugin } from "./artifact.js";

function signedArtifact(tool: Tool, schemaRegistry?: Record<string, unknown>) {
  const server = { name: "example", url: "https://example.test/mcp", tools: [tool] };
  const payload = {
    version: 1,
    configuration: { version: 1, servers: [server] },
    schemas: [{ ...server, source: "provided" }],
    ...(schemaRegistry === undefined ? {} : { schemaRegistry })
  };
  const json = JSON.stringify(payload, (_key, value: unknown) =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value);
  return { ...payload, digest: createHash("sha256").update(json).digest("hex") };
}

it.each(["inputSchema", "outputSchema"] as const)("rejects a digest-valid malformed %s without a registry", async field => {
  const tool = { name: "echo", inputSchema: { type: "object" as const },
    [field]: { type: "object" as const, properties: { value: { type: "text" } } } };
  const artifact = signedArtifact(tool);
  const fetch = vi.fn();
  await expect(remoteMcpArtifactPlugin(artifact, { binding: { env: {} }, commands: { fetch } }))
    .rejects.toThrow("type must be a JSON Schema type");
  expect(fetch).not.toHaveBeenCalled();
  await expect(parseRemoteMcpArtifact(artifact)).rejects.toThrow("type must be a JSON Schema type");
});

it("accepts self-contained input and output schemas with local references", async () => {
  const schema = { type: "object" as const, $defs: { value: { type: "string" } },
    properties: { value: { $ref: "#/$defs/value" } } };
  const artifact = signedArtifact({ name: "echo", inputSchema: schema, outputSchema: schema });
  await expect(parseRemoteMcpArtifact(JSON.stringify(artifact))).resolves.toEqual(artifact);
  const generated = await generateRemoteMcpArtifact(artifact.configuration);
  await expect(parseRemoteMcpArtifact(generated.json)).resolves.toEqual(generated.artifact);
});

it("validates tool schemas against the captured registry", async () => {
  const schema = { type: "object" as const, properties: { value: { $ref: "https://example.test/value" } } };
  const tool = { name: "echo", inputSchema: schema, outputSchema: schema };
  const artifact = signedArtifact(tool, { "https://example.test/value": { type: "string" } });
  await expect(parseRemoteMcpArtifact(artifact)).resolves.toEqual(artifact);
  await expect(parseRemoteMcpArtifact(signedArtifact(tool, {}))).rejects.toThrow();
});
