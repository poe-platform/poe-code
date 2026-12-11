import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand, type GhHttpRequest, type GhCommandOptions } from "./index.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const body = (request: GhHttpRequest) => JSON.parse(decoder.decode(request.body));
function harness(reply: (request: GhHttpRequest) => unknown, options: GhCommandOptions = {}) {
  const requests: GhHttpRequest[] = [];
  const fs = createMemoryFuseFileSystem();
  const gh = createGhCommand({ ...options, http: async request => { requests.push(request); return { status: 200, headers: {}, body: encoder.encode(JSON.stringify(reply(request))) }; } });
  return { requests, async run(args: string[]) {
    let stdout = "", stderr = "";
    const result = await gh.execute({ command: "gh", args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += decoder.decode(bytes); } }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } };
}
const page = (nodes: unknown[]) => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });
function fixture(request: GhHttpRequest): unknown {
  const path = new URL(request.url).pathname;
  if (path === "/user") return { login: "viewer" };
  if (path.includes("/labels/")) return { name: "bug" };
  if (path.includes("/assignees/")) return {};
  if (path.includes("/users/")) return { login: "reviewer" };
  if (path.includes("/teams/")) return { slug: "maintainers" };
  if (path.endsWith("/milestones")) return [{ number: 4, title: "Next" }];
  if (path === "/graphql") {
    const query = body(request).query as string;
    if (query.includes("mutation")) return { data: query.includes("addProjectV2ItemById") ? { addProjectV2ItemById: { item: { id: "PVTI_new" } } } : { deleteProjectV2Item: { deletedItemId: "PVTI_old" } } };
    if (query.includes("projectItems")) return { data: { node: { projectItems: page([{ id: "PVTI_old", project: { id: "PVT_old", title: "Old" } }]) } } };
    const connection = page([{ id: "PVT_new", title: "Roadmap" }, { id: "PVT_old", title: "Old" }]);
    return { data: { repository: { projectsV2: connection }, repositoryOwner: { projectsV2: connection }, viewer: { projectsV2: page([]) } } };
  }
  return { node_id: "I_8", number: 8, html_url: "https://github.com/owner/repo/issues/8", default_branch: "trunk" };
}

test("issue creation resolves milestone, self-assignee and project IDs before mutation", async () => {
  const h = harness(fixture);
  const result = await h.run(["issue", "new", "-R", "owner/repo", "-t", "Title", "-b", "Body", "-l", "bug", "-a", "@me", "-m", "Next", "-p", "Roadmap"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const mutations = h.requests.filter(request => request.method !== "GET" && (!request.url.endsWith("/graphql") || body(request).query.includes("mutation")));
  assert.deepEqual(body(mutations[0]!), { title: "Title", body: "Body", labels: ["bug"], assignees: ["viewer"], milestone: 4 });
  assert.deepEqual(body(mutations[1]!).variables.input, { projectId: "PVT_new", contentId: "I_8" });
  assert.equal(result.stdout, "https://github.com/owner/repo/issues/8\n");
});

test("PR creation applies validated issue metadata and user/team reviews", async () => {
  const h = harness(fixture);
  const result = await h.run(["pr", "create", "-R", "owner/repo", "-t", "Title", "-H", "feature", "-B", "trunk", "-l", "bug", "-a", "viewer", "-m", "Next", "-r", "reviewer,owner/maintainers", "--no-maintainer-edit", "--draft=false"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const mutations = h.requests.filter(request => request.method !== "GET");
  assert.deepEqual(body(mutations[0]!), { title: "Title", head: "feature", base: "trunk", draft: false, maintainer_can_modify: false });
  assert.deepEqual(body(mutations[1]!), { labels: ["bug"], assignees: ["viewer"], milestone: 4 });
  assert.equal(mutations[1]?.method, "PATCH");
  assert.equal(new URL(mutations[1]!.url).pathname, "/repos/owner/repo/issues/8");
  assert.deepEqual(body(mutations[2]!), { reviewers: ["reviewer"], team_reviewers: ["maintainers"] });
});

test("project edits resolve membership IDs and retain ordinary body edits", async () => {
  for (const kind of ["issue", "pr"]) {
    const h = harness(fixture);
    const result = await h.run([kind, "edit", "8", "-R", "owner/repo", "--add-project", "Roadmap", "--remove-project", "Old", "--body", "Updated"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const mutations = h.requests.filter(request => request.method !== "GET" && (!request.url.endsWith("/graphql") || body(request).query.includes("mutation")));
    assert.deepEqual(body(mutations[0]!), { body: "Updated" });
    assert.deepEqual(mutations.slice(1).map(request => body(request).variables.input), [{ projectId: "PVT_old", itemId: "PVTI_old" }, { projectId: "PVT_new", contentId: "I_8" }]);
  }
});

test("missing or ambiguous metadata is rejected before issue creation or editing", async () => {
  for (const args of [
    ["issue", "create", "-t", "Title", "--milestone", "Missing"],
    ["pr", "create", "-t", "Title", "-H", "feature", "--project", "Missing"],
    ["issue", "edit", "8", "--body", "Changed", "--add-project", "Missing"],
  ]) {
    const h = harness(fixture);
    const result = await h.run([...args, "-R", "owner/repo"]);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("not found"), result.stderr);
    assert.ok(h.requests.every(request => request.method === "GET" || request.url.endsWith("/graphql") && !body(request).query.includes("mutation")));
  }
  const ambiguous = harness(request => request.url.endsWith("/graphql") && body(request).query.includes("repositoryOwner") ? { data: { repositoryOwner: { projectsV2: page([{ id: "PVT_duplicate", title: "Roadmap" }]) } } } : fixture(request));
  const result = await ambiguous.run(["issue", "create", "-t", "Title", "--project", "Roadmap", "-R", "owner/repo"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("ambiguous"));
  assert.ok(ambiguous.requests.every(request => request.method === "GET" || !body(request).query.includes("mutation")));
});

test("project enumeration refuses truncated or looping selections before writes", async () => {
  const h = harness(request => request.url.endsWith("/graphql") ? { data: { repository: { projectsV2: { nodes: [{ id: "PVT_new", title: "Roadmap" }], pageInfo: { hasNextPage: true, endCursor: "same" } } } } } : fixture(request), { limits: { maxItems: 1 } });
  const result = await h.run(["issue", "create", "-t", "Title", "--project", "Roadmap", "-R", "owner/repo"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("maxItems"), result.stderr);
  assert.ok(h.requests.every(request => request.method === "GET" || !body(request).query.includes("mutation")));
  const looping = harness(request => request.url.endsWith("/graphql") ? { data: { repository: { projectsV2: { nodes: [], pageInfo: { hasNextPage: true, endCursor: "same" } } } } } : fixture(request));
  assert.ok((await looping.run(["issue", "create", "-t", "Title", "--project", "Roadmap", "-R", "owner/repo"])).stderr.includes("repeated a cursor"));
});

test("project discovery follows cursor pages and skips inaccessible null nodes", async () => {
  const h = harness(request => {
    if (!request.url.endsWith("/graphql") || !body(request).query.includes("repository(owner:")) return fixture(request);
    return { data: { repository: { projectsV2: body(request).variables.after ? page([null, { id: "PVT_new", title: "Roadmap" }]) : { nodes: [], pageInfo: { hasNextPage: true, endCursor: "next" } } } } };
  });
  const result = await h.run(["issue", "create", "-t", "Title", "--project", "Roadmap", "-R", "owner/repo"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(h.requests.filter(request => request.url.endsWith("/graphql") && body(request).query.includes("repository(owner:")).length, 2);
});

test("project permission failures and metadata budgets stop before creation", async () => {
  const denied = harness(request => request.url.endsWith("/graphql") ? { errors: [{ message: "read:project scope required" }] } : fixture(request));
  const args = ["issue", "create", "-t", "Title", "--project", "Roadmap", "-R", "owner/repo"];
  const result = await denied.run(args);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("read:project scope required"));
  assert.equal(denied.requests.length, 1);
  const bounded = harness(fixture, { limits: { maxHttpRequests: 1 } });
  const exceeded = await bounded.run(args);
  assert.equal(exceeded.exitCode, 1);
  assert.ok(exceeded.stderr.includes("HTTP request limit"));
  assert.equal(bounded.requests.length, 1);
});
