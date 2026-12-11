import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "safe-bash-contracts/filesystem";
import { createGhCommand, createGitHubBackend, type GhHttpRequest, type GhHttpResponse, type GhCommandOptions } from "./index.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
function json(data: unknown, status = 200, headers: Record<string, string> = {}): GhHttpResponse {
  return { status, headers, body: encoder.encode(JSON.stringify(data)) };
}
function harness(reply: (request: GhHttpRequest) => GhHttpResponse, options: GhCommandOptions = {}) {
  const requests: GhHttpRequest[] = [];
  const backend = createGitHubBackend();
  const fs = createMemoryFuseFileSystem();
  const command = createGhCommand({ ...options, backend, http: async request => { requests.push(request); return reply(request); } });
  return { requests, backend, fs, async run(args: string[], signal = new AbortController().signal) {
    let stdout = "", stderr = "";
    const result = await command.execute({ command: "gh", args, cwd: "/", env: {}, fs, signal,
      stdin: (async function* () { yield encoder.encode("stdin body"); })(),
      stdout: { async write(bytes) { stdout += decoder.decode(bytes); } },
      stderr: { async write(bytes) { stderr += decoder.decode(bytes); } },
    });
    assert.equal(backend.repos.has("owner/repo"), false);
    return { ...result, stdout, stderr };
  } };
}
const body = (request: GhHttpRequest) => JSON.parse(decoder.decode(request.body));
const repo = { node_id: "R_repo", full_name: "owner/repo", default_branch: "trunk", html_url: "https://github.com/owner/repo", parent: { full_name: "upstream/repo" } };
const issue = { node_id: "I_7", number: 7, title: "Fix the bug!", html_url: "https://github.com/owner/repo/issues/7" };
const pull = { node_id: "PR_7", number: 7, head: { sha: "head-oid", ref: "feature" } };

test("repository creation and aliases send explicit settings to GitHub", async () => {
  for (const alias of ["create", "new"]) {
    const h = harness(request => new URL(request.url).pathname === "/user" ? json({ login: "owner" }) : json(repo));
    const result = await h.run(["repo", alias, "repo", "--private", "--add-readme", "--disable-issues=false", "--disable-wiki", "-d", "Description", "-h", "https://example.com", "-g", "Node", "-l", "mit"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(h.requests[1]?.method, "POST");
    assert.equal(new URL(h.requests[1]!.url).pathname, "/user/repos");
    assert.deepEqual(body(h.requests[1]!), { name: "repo", private: true, visibility: "private", description: "Description", homepage: "https://example.com", auto_init: true, has_issues: true, has_wiki: false, gitignore_template: "Node", license_template: "mit" });
    assert.equal(result.stdout.trim(), repo.html_url);
  }
});

test("fork and sync use remote branches and preserve explicit false flags", async () => {
  const h = harness(request => request.method === "GET" ? json(repo) : json({ html_url: repo.html_url }));
  assert.equal((await h.run(["repo", "fork", "owner/repo", "--clone=false", "--remote=false", "--org", "target", "--fork-name", "copy", "--default-branch-only=false"])).exitCode, 0);
  assert.deepEqual(body(h.requests[0]!), { organization: "target", name: "copy", default_branch_only: false });
  assert.equal(new URL(h.requests[0]!.url).pathname, "/repos/owner/repo/forks");
  assert.equal((await h.run(["repo", "sync", "owner/repo"])).exitCode, 0);
  assert.equal(new URL(h.requests.at(-1)!.url).pathname, "/repos/owner/repo/merge-upstream");
  assert.deepEqual(body(h.requests.at(-1)!), { branch: "trunk" });
});

test("deploy keys use VFS input, native JSON fields, pagination and deletion", async () => {
  const h = harness(request => request.method === "GET" ? json([{ id: 8, title: "Deploy", key: "ssh-ed25519 key", read_only: true, created_at: "today" }]) : json({ id: 8 }));
  await writeFuseFile(h.fs, "/key.pub", encoder.encode("ssh-ed25519 key\n"));
  assert.equal((await h.run(["repo", "deploy-key", "add", "/key.pub", "-R", "owner/repo", "-t", "Deploy", "--allow-write=false"])).exitCode, 0);
  assert.deepEqual(body(h.requests[0]!), { title: "Deploy", key: "ssh-ed25519 key", read_only: true });
  const result = await h.run(["repo", "deploy-key", "list", "-R", "owner/repo", "--json", "id,title,readOnly,createdAt"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ id: 8, title: "Deploy", readOnly: true, createdAt: "today" }]);
  assert.equal((await h.run(["repo", "deploy-key", "delete", "8", "-R", "owner/repo"])).exitCode, 0);
  assert.equal(h.requests.at(-1)?.method, "DELETE");
});

test("autolinks support create, get/view, list and delete with native projection", async () => {
  const link = { id: 9, key_prefix: "BUG-", url_template: "https://example.com/<num>", is_alphanumeric: true };
  const h = harness(request => json(new URL(request.url).pathname.endsWith("/autolinks") && request.method === "GET" ? [link] : link));
  const created = await h.run(["repo", "autolink", "create", "BUG-", "https://example.com/<num>", "--numeric=false", "-R", "owner/repo"]);
  assert.equal(created.exitCode, 0, created.stderr);
  assert.deepEqual(body(h.requests[0]!), { key_prefix: "BUG-", url_template: "https://example.com/<num>", is_alphanumeric: true });
  for (const action of ["get", "view", "list"]) {
    const result = await h.run(["repo", "autolink", action, ...(action === "list" ? [] : ["9"]), "-R", "owner/repo", "--json", "keyPrefix,urlTemplate", "--jq", action === "list" ? ".[0].keyPrefix" : ".keyPrefix"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "BUG-\n");
  }
  assert.equal((await h.run(["repo", "autolink", "delete", "9", "-R", "owner/repo"])).exitCode, 0);
  assert.equal(h.requests.at(-1)?.method, "DELETE");
});

test("repository templates and credits read actual GitHub data", async () => {
  const cases = [
    { args: ["gitignore", "list"], response: ["Ruby", "Node"], output: "Ruby\nNode\n", path: "/gitignore/templates" },
    { args: ["gitignore", "view", "Ruby"], response: { source: "vendor/\n" }, output: "vendor/\n", path: "/gitignore/templates/Ruby" },
    { args: ["license", "list"], response: [{ key: "mit", name: "MIT License" }], output: "mit\tMIT License\n", path: "/licenses" },
    { args: ["license", "view", "mit"], response: { body: "Real license\n" }, output: "Real license\n", path: "/licenses/mit" },
    { args: ["credits", "-R", "owner/repo"], response: [{ login: "alice" }, { login: "bob" }], output: "Contributors: alice, bob\n", path: "/repos/owner/repo/contributors" },
  ];
  for (const entry of cases) {
    const h = harness(() => json(entry.response));
    const result = await h.run(["repo", ...entry.args]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, entry.output);
    assert.equal(new URL(h.requests[0]!.url).pathname, entry.path);
  }
});

test("PR ready, undo, merge/rebase branch updates and revert use real GraphQL mutations", async () => {
  const cases = [
    { args: ["ready"], mutation: "markPullRequestReadyForReview", input: { pullRequestId: "PR_7" } },
    { args: ["ready", "--undo"], mutation: "convertPullRequestToDraft", input: { pullRequestId: "PR_7" } },
    { args: ["ready", "--undo=false"], mutation: "markPullRequestReadyForReview", input: { pullRequestId: "PR_7" } },
    { args: ["update-branch"], mutation: "updatePullRequestBranch", input: { pullRequestId: "PR_7", expectedHeadOid: "head-oid", updateMethod: "MERGE" } },
    { args: ["update-branch", "--rebase"], mutation: "updatePullRequestBranch", input: { pullRequestId: "PR_7", expectedHeadOid: "head-oid", updateMethod: "REBASE" } },
    { args: ["revert", "-t", "Undo", "-F", "-", "--draft=false"], mutation: "revertPullRequest", input: { pullRequestId: "PR_7", title: "Undo", body: "stdin body", draft: false } },
  ];
  for (const entry of cases) {
    const h = harness(request => request.method === "GET" ? json(pull) : json({ data: { [entry.mutation]: { pullRequest: { url: "https://github.com/owner/repo/pull/7" }, revertPullRequest: { url: "https://github.com/owner/repo/pull/8" } } } }));
    const result = await h.run(["pr", ...entry.args, "7", "-R", "owner/repo"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const sent = body(h.requests.at(-1)!);
    assert.ok(sent.query.includes(entry.mutation));
    assert.deepEqual(sent.variables.input, entry.input);
    if (entry.args[0] === "revert") assert.equal(result.stdout, "https://github.com/owner/repo/pull/8\n");
  }
});

test("issue deletion, pins and transfer resolve GitHub node IDs", async () => {
  for (const [sub, mutation] of [["delete", "deleteIssue"], ["pin", "pinIssue"], ["unpin", "unpinIssue"], ["transfer", "transferIssue"]]) {
    const h = harness(request => request.method === "GET" ? json(request.url.endsWith("/destination") ? { node_id: "R_dest" } : issue) : json({ data: { [mutation!]: { issue: { url: "https://github.com/owner/destination/issues/1" }, clientMutationId: null } } }));
    const result = await h.run(["issue", sub!, "https://github.com/owner/repo/issues/7", ...(sub === "transfer" ? ["owner/destination"] : [])]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(body(h.requests.at(-1)!).variables.input, { issueId: "I_7", ...(sub === "transfer" ? { repositoryId: "R_dest" } : {}) });
  }
});

test("issue develop creates an actually linked branch using the remote default base", async () => {
  const h = harness(request => {
    const path = new URL(request.url).pathname;
    if (path === "/graphql") return json({ data: { createLinkedBranch: { linkedBranch: { ref: { name: "7-fix-the-bug", repository: { url: repo.html_url } } } } } });
    return json(path.endsWith("/issues/7") ? issue : path.endsWith("/branches/trunk") ? { commit: { sha: "base-oid" } } : repo);
  });
  const result = await h.run(["issue", "develop", "7", "-R", "owner/repo", "--checkout=false"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(body(h.requests.at(-1)!).variables.input, { issueId: "I_7", repositoryId: "R_repo", oid: "base-oid", name: "7-fix-the-bug" });
  assert.equal(result.stdout, "https://github.com/owner/repo/tree/7-fix-the-bug\n");
});

test("admin HTTP/GraphQL errors and excluded local operations cannot report success", async () => {
  const failed = harness(() => json({ message: "denied" }, 403));
  const result = await failed.run(["repo", "fork", "owner/repo"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("403"));
  const graphql = harness(request => request.method === "GET" ? json(issue) : json({ data: { pinIssue: null }, errors: [{ message: "Pin limit reached" }] }));
  const pin = await graphql.run(["issue", "pin", "7", "-R", "owner/repo"]);
  assert.equal(pin.exitCode, 1);
  assert.ok(pin.stderr.includes("Pin limit reached"));
  const excluded = harness(() => { throw new Error("unexpected HTTP"); });
  for (const args of [["repo", "fork", "owner/repo", "--clone"], ["repo", "create", "name", "--push"], ["issue", "develop", "7", "-R", "owner/repo", "--checkout"]]) {
    assert.equal((await excluded.run(args)).exitCode, 1);
  }
  assert.equal(excluded.requests.length, 0);
});

test("admin status preserves native group names, JSON fields and jq", async () => {
  for (const command of ["pr", "issue"]) {
    const h = harness(request => {
      const url = new URL(request.url);
      if (url.pathname === "/user") return json({ login: "real-viewer" });
      if (url.pathname === "/search/issues") {
        assert.ok(url.searchParams.get("q")?.includes("real-viewer"));
        return json({ items: [{ number: 7 }] });
      }
      return json({ data: { repository: { [command === "pr" ? "pullRequest" : "issue"]: { number: 7, title: "Remote" } } } });
    });
    const result = await h.run([command, "status", "-R", "owner/repo", "--json", "number,title"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const groups = command === "pr" ? ["createdBy", "needsReview"] : ["assigned", "createdBy", "mentioned"];
    assert.deepEqual(JSON.parse(result.stdout), Object.fromEntries(groups.map(group => [group, [{ number: 7, title: "Remote" }]])));
    const jq = await h.run([command, "status", "-R", "owner/repo", "--json", "number,title", "--jq", ".createdBy[0].title"]);
    assert.equal(jq.stdout, "Remote\n");
  }
});

test("admin lists paginate with bounded requests, items, bytes, and cancellation", async () => {
  const reply = (request: GhHttpRequest) => json([{ id: new URL(request.url).searchParams.has("page") ? 2 : 1, title: "key", key: "ssh-key", read_only: true, created_at: "today" }], 200, { Link: '<https://api.github.com/repos/owner/repo/keys?page=2>; rel="next"' });
  const args = ["repo", "deploy-key", "list", "-R", "owner/repo", "--json", "id"];
  const h = harness(reply, { limits: { maxItems: 2 } });
  const result = await h.run(args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ id: 1 }, { id: 2 }]);
  const bounded = harness(reply, { limits: { maxHttpRequests: 1 } });
  assert.ok((await bounded.run(args)).stderr.includes("HTTP request limit"));
  assert.equal(bounded.requests.length, 1);
  const repeated = harness(reply);
  assert.ok((await repeated.run(args)).stderr.includes("repeated a page"));
  const bytes = harness(reply, { limits: { maxHttpBytes: 1 } });
  assert.equal((await bytes.run(args)).exitCode, 1);
  const controller = new AbortController();
  const cancelled = harness(request => { assert.equal(request.signal, controller.signal); controller.abort(); return reply(request); });
  await assert.rejects(cancelled.run(args, controller.signal), { name: "AbortError" });
});

test("linked branch listing paginates GraphQL and rejects cursor loops", async () => {
  const h = harness(request => {
    if (request.method === "GET") return json(issue);
    const second = body(request).variables.after !== null;
    return json({ data: { node: { linkedBranches: { nodes: [{ ref: { name: second ? "second" : "first", repository: { url: repo.html_url } } }], pageInfo: { hasNextPage: !second, endCursor: "cursor" } } } } });
  });
  const result = await h.run(["issue", "develop", "7", "--list", "-R", "owner/repo"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "first\thttps://github.com/owner/repo/tree/first\nsecond\thttps://github.com/owner/repo/tree/second\n");
  assert.equal(h.requests.length, 3);
  const repeated = harness(request => request.method === "GET" ? json(issue) : json({ data: { node: { linkedBranches: { nodes: [], pageInfo: { hasNextPage: true, endCursor: "same" } } } } }));
  const loop = await repeated.run(["issue", "develop", "7", "--list", "-R", "owner/repo"]);
  assert.equal(loop.exitCode, 1);
  assert.ok(loop.stderr.includes("repeated a cursor"));
});

test("explicit source sync honors fast-forward and force with remote SHAs", async () => {
  for (const force of [false, true]) {
    const h = harness(request => json(request.url.includes("/branches/") ? { commit: { sha: "upstream-sha" } } : repo));
    const result = await h.run(["repo", "sync", "owner/repo", "--source", "upstream/repo", "--branch", "feature/one", `--force=${force}`]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new URL(h.requests[1]!.url).pathname, "/repos/upstream/repo/branches/feature%2Fone");
    assert.equal(h.requests.at(-1)?.method, "PATCH");
    assert.deepEqual(body(h.requests.at(-1)!), { sha: "upstream-sha", force });
  }
});

test("enterprise mutations resolve selector URLs and use the GraphQL endpoint", async () => {
  const h = harness(request => json(request.method === "GET" ? issue : { data: { pinIssue: { issue: { url: "https://git.example/owner/repo/issues/7" } } } }));
  const result = await h.run(["issue", "pin", "https://git.example/owner/repo/issues/7"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(h.requests[0]?.url, "https://git.example/api/v3/repos/owner/repo/issues/7");
  assert.equal(h.requests[1]?.url, "https://git.example/api/graphql");
  assert.equal(h.requests[1]?.headers.authorization, undefined);
});

test("short explicit false booleans do not turn into write or checkout requests", async () => {
  const h = harness(() => json({ id: 9 }));
  await writeFuseFile(h.fs, "/key.pub", encoder.encode("ssh-ed25519 key"));
  const result = await h.run(["repo", "deploy-key", "add", "/key.pub", "-R", "owner/repo", "-w=false"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(body(h.requests[0]!).read_only, true);
});

test("repo organization and template creation select correct endpoints", async () => {
  const h = harness(request => json(new URL(request.url).pathname === "/user" ? { login: "viewer" } : repo));
  const created = await h.run(["repo", "create", "org/new", "--internal"]);
  assert.equal(created.exitCode, 0, created.stderr);
  assert.equal(h.requests.at(-1)?.url, "https://api.github.com/orgs/org/repos");
  const templateHarness = harness(request => {
    if (request.method === "GET") return json(request.url.endsWith("/user") ? { login: "viewer", node_id: "U_viewer" } : request.url.endsWith("/users/org") ? { node_id: "O_org" } : { node_id: "R_template" });
    const input = body(request);
    return json({ data: input.query.includes("cloneTemplateRepository") ? { cloneTemplateRepository: { repository: { id: "R_created", url: repo.html_url } } } : { updateRepository: { repository: { id: "R_created" } } } });
  });
  const template = await templateHarness.run(["repo", "new", "org/new", "--internal", "--template", "owner/template", "--include-all-branches", "--homepage", "https://example.com", "--disable-wiki", "--disable-issues=false"]);
  assert.equal(template.exitCode, 0, template.stderr);
  const mutations = templateHarness.requests.filter(request => request.method === "POST");
  assert.deepEqual(body(mutations[0]!).variables.input, { ownerId: "O_org", repositoryId: "R_template", name: "new", visibility: "INTERNAL", includeAllBranches: true });
  assert.deepEqual(body(mutations[1]!).variables.input, { repositoryId: "R_created", homepageUrl: "https://example.com", hasWikiEnabled: false, hasIssuesEnabled: true });
});

test("issue and PR new aliases use the same real creation endpoints", async () => {
  for (const command of ["issue", "pr"]) {
    const h = harness(request => json(request.method === "GET" ? repo : { html_url: `https://github.com/owner/repo/${command === "pr" ? "pull" : "issues"}/8` }));
    const result = await h.run([command, "new", "-R", "owner/repo", "-t", "Title", "-b", "Body", ...(command === "pr" ? ["-H", "feature", "-B", "trunk"] : [])]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(h.requests.at(-1)?.method, "POST");
    assert.equal(new URL(h.requests.at(-1)!.url).pathname, `/repos/owner/repo/${command === "pr" ? "pulls" : "issues"}`);
  }
});
