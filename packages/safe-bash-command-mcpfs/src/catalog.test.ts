import { expect, it } from "vitest";
import type { HttpTransportFetch } from "tiny-mcp-client";
import { discover } from "./catalog.js";
import { fixture } from "./fixture.js";

it.each(["skill://demo", "file:///demo", "urn:demo"])("applies every enclosing manifest at URI boundaries: %s", async root => {
  const f = fixture();
  const file = (uri: string) => ({ uri, size: 1, digest: `sha256:${"0".repeat(64)}` });
  const parent = `${root}/SKILL.md`, child = `${root}/nested/SKILL.md`;
  const shared = `${root}/nested/shared.txt`, parentOnly = `${root}/nested/parent.txt`;
  const childOnly = `${root}/nested/child.txt`, sibling = `${root}-other/SKILL.md`;
  const fetch: HttpTransportFetch = async (url, init) => {
    const response = await f.fetch(url, init);
    if (!response.ok) return response;
    const envelope = await response.json();
    if (envelope.result.resources) envelope.result.resources = [{ uri: `${root}/unlisted.txt`, name: "unlisted" }];
    if (envelope.result.skills) envelope.result.skills = [
      { uri: parent, frontmatter: { name: "demo", description: "Parent" }, resources: [parent, child, shared, parentOnly].map(file) },
      { uri: child, frontmatter: { name: "nested", description: "Child" }, resources: [child, shared, childOnly].map(file) },
      { uri: sibling, frontmatter: { name: "demo-other", description: "Sibling" }, resources: [file(sibling)] }
    ];
    return Response.json(envelope);
  };
  const catalog = await discover({ name: "a", url: "https://a/mcp" }, "files", { fetch }, () => {}, 10);
  expect(catalog.entries.filter(entry => entry.path[0] === "skills").map(entry => entry.data.uri).sort())
    .toEqual([parent, child, shared, sibling].sort());
  expect(catalog.entries.filter(entry => entry.path[0] === "resources").map(entry => entry.data.uri).sort())
    .toEqual([parent, child, shared, parentOnly, childOnly, sibling, `${root}/unlisted.txt`].sort());
});

it.each(["skill://demo", "file:///demo", "urn:demo"])("prunes dynamic directories at static manifest boundaries: %s", async root => {
  const f = fixture(), directories: string[] = [];
  const fetch: HttpTransportFetch = async (url, init) => {
    const request = init?.body && JSON.parse(String(init.body));
    if (request?.method === "resources/directory/read") {
      directories.push(request.params.uri);
      return Response.json({ jsonrpc: "2.0", id: request.id, result: {
        resultType: "complete", ttlMs: 0, cacheScope: "private",
        resources: request.params.uri === root ? ["static", "static-other"].map(name => ({ uri: `${root}/${name}`, name, mimeType: "inode/directory" })) : []
      } });
    }
    const response = await f.fetch(url, init);
    if (!response.ok) return response;
    const payload = await response.json();
    if (payload.result.capabilities) payload.result.capabilities.extensions["io.modelcontextprotocol/skills"].directoryRead = true;
    if (payload.result.skills) payload.result.skills = [
      { uri: `${root}/static/SKILL.md`, frontmatter: { name: "static", description: "Static" }, resources: [{ uri: `${root}/static/SKILL.md`, size: 0, digest: `sha256:${"0".repeat(64)}` }] },
      ...[root, `${root}/static/nested`, `${root}-other`].map(uri => ({ uri: `${uri}/SKILL.md`, frontmatter: { name: uri.slice(Math.max(uri.lastIndexOf("/"), uri.indexOf(":")) + 1), description: "Dynamic" }, resources: "dynamic" }))
    ];
    return Response.json(payload);
  };
  await discover({ name: "a", url: "https://a/mcp" }, "files", { fetch }, () => {}, 20);
  expect(directories.sort()).toEqual([root, `${root}/static-other`, `${root}-other`].sort());
});
