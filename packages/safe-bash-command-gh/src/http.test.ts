import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand, createGitHubBackend, evalSyncGh, type GhHttpRequest, type GhHttpResponse, type GhCommandOptions } from "./index.js";

const encoder = new TextEncoder();
function json(data: unknown, headers: Record<string, string> = {}, status = 200): GhHttpResponse {
  return { status, headers, body: encoder.encode(JSON.stringify(data)) };
}
function harness(reply: (request: GhHttpRequest) => GhHttpResponse | Promise<GhHttpResponse>, options: GhCommandOptions = {}) {
  const requests: GhHttpRequest[] = [];
  const backend = createGitHubBackend();
  const command = createGhCommand({ backend, ...options, http: async request => { requests.push(request); return reply(request); } });
  const fs = createMemoryFuseFileSystem();
  return { requests, backend, command, fs, async run(args: string[], signal = new AbortController().signal, stdin = "") {
    let stdout = "";
    let stderr = "";
    const result = await command.execute({ command: "gh", args, cwd: "/", env: {}, fs, signal,
      stdin: (async function* () { if (stdin) yield encoder.encode(stdin); })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } };
}

const repo = { id: 9, node_id: "R_live", name: "repo", full_name: "owner/repo", owner: { login: "owner" }, default_branch: "live-branch", html_url: "https://github.com/owner/repo", description: "Live repository", private: true };
const pull = { id: 10, node_id: "PR_live", number: 123, title: "Live PR", body: "From GitHub", state: "open", draft: false, html_url: "https://github.com/owner/repo/pull/123", user: { login: "human" }, head: { ref: "feature", sha: "head-sha", repo }, base: { ref: "live-branch", sha: "base-sha", repo }, labels: [], assignees: [] };

for (const [template, expected] of [
  ["{{.title}}", "Release"],
  ["{{if .missing}}x{{end}}", ""],
  ["{{range .items}}{{.}}{{end}}", ""],
  ["{{.title}}\n", "Release\n"],
  ["{{.title}}\n\n", "Release\n\n"],
  ['{{printf "%s\\n\\n" .title}}', "Release\n\n"],
]) {
  test(`API templates preserve exact rendered bytes: ${JSON.stringify(template)}`, async () => {
    const h = harness(() => json({ title: "Release", items: [] }));
    const result = await h.run(["api", "probe", "--template", template!]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
    assert.equal(h.requests.length, 1);
  });
}

test("HTTP repo metadata and JSON projection use the response without creating offline repositories", async () => {
  const h = harness(() => json(repo));
  const result = await h.run(["repo", "view", "owner/repo", "--json", "defaultBranchRef,nameWithOwner"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { defaultBranchRef: { name: "live-branch" }, nameWithOwner: "owner/repo" });
  assert.equal(h.requests[0]?.url, "https://api.github.com/repos/owner/repo");
  assert.equal(h.backend.repos.size, 1);
  assert.equal(h.backend.repos.has("owner/repo"), false);
});

test("HTTP search sends qualifiers and follows pagination, preserving JSON and jq", async () => {
  const h = harness(request => {
    const url = new URL(request.url);
    assert.equal(url.pathname, "/search/code");
    assert.equal(url.searchParams.get("q"), "needle repo:owner/repo");
    return url.searchParams.has("page") ? json({ items: [{ path: "second.ts" }] }) : json({ items: [{ path: "first.ts" }] }, { Link: '<https://api.github.com/search/code?q=needle+repo%3Aowner%2Frepo&page=2>; rel="next"' });
  });
  const result = await h.run(["search", "code", "needle", "--repo", "owner/repo", "--limit", "2", "--json", "path", "--jq", ".[].path"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "first.ts\nsecond.ts\n");
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests[0]?.headers.accept, "application/vnd.github.text-match+json");
});

test("HTTP PR views resolve URLs, fetch comments, and preserve templates", async () => {
  const h = harness(request => request.url.endsWith("/graphql") ? json({ data: { repository: { pullRequest: { comments: { nodes: [{ id: "IC_7", author: { login: "reviewer" }, body: "Real comment", createdAt: "today", url: "comment-url" }], pageInfo: { hasNextPage: false } } } } } }) : json(pull));
  const result = await h.run(["pr", "view", "https://github.com/owner/repo/pull/123", "--json", "number,comments", "--template", "{{.number}} {{range .comments}}{{.body}}{{end}}"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "123 Real comment\n");
  assert.equal(h.requests[0]?.url, "https://api.github.com/repos/owner/repo/pulls/123");
  assert.equal(new URL(h.requests[1]!.url).pathname, "/graphql");
});

test("HTTP sync evaluation always defers, including mutations and aliases", () => {
  const h = harness(() => json(repo));
  h.backend.config.aliases.live = "repo view owner/repo --json name";
  for (const args of [["repo", "view", "owner/repo", "--json", "name"], ["issue", "create", "-R", "owner/repo", "-t", "Title"], ["live"]]) {
    assert.equal(evalSyncGh(h.command.execute, args, {}), undefined);
  }
  assert.equal(h.backend.repos.size, 1);
  assert.equal(h.backend.repos.has("owner/repo"), false);
});

test("unsupported HTTP capabilities fail explicitly without mutating offline state", async () => {
  const h = harness(() => { throw new Error("unexpected request"); });
  for (const args of [["repo", "clone", "owner/repo"], ["pr", "checkout", "123", "-R", "owner/repo"], ["release", "verify", "v1", "-R", "owner/repo"], ["extension", "install", "owner/ext"]]) {
    const result = await h.run(args);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /not supported with injected HTTP/u);
  }
  assert.equal(h.backend.repos.size, 1);
  assert.equal(h.backend.repos.has("owner/repo"), false);
});

test("HTTP errors, budgets and cancellation cannot become simulated success", async () => {
  const failed = harness(() => json({ message: "Not Found" }, {}, 404));
  const result = await failed.run(["repo", "view", "owner/repo"]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /HTTP 404/u);
  const bounded = harness(() => json({ items: [{ path: "one" }] }, { link: '<https://api.github.com/search/code?page=2>; rel="next"' }), { limits: { maxHttpRequests: 1 } });
  assert.match((await bounded.run(["search", "code", "needle"])).stderr, /HTTP request limit/u);
  assert.equal(bounded.requests.length, 1);
  const controller = new AbortController();
  const cancelled = harness(request => { assert.equal(request.signal, controller.signal); controller.abort(); return json(repo); });
  await assert.rejects(cancelled.run(["repo", "view", "owner/repo"], controller.signal), { name: "AbortError" });
});

test("HTTP read families use real response fields and endpoints", async () => {
  const cases: Array<{ args: string[]; path: string; response: unknown; expected: unknown }> = [
    { args: ["issue", "view", "7", "--json", "number,state"], path: "/repos/owner/repo/issues/7", response: { number: 7, user: { login: "reporter" }, state: "closed" }, expected: { number: 7, state: "CLOSED" } },
    { args: ["pr", "list", "--json", "number,title"], path: "/repos/owner/repo/pulls", response: [pull], expected: [{ number: 123, title: "Live PR" }] },
    { args: ["release", "view", "v2", "--json", "tagName,assets"], path: "/repos/owner/repo/releases/tags/v2", response: { tag_name: "v2", assets: [{ name: "binary", content_type: "application/octet-stream", browser_download_url: "https://github.com/binary" }] }, expected: { tagName: "v2", assets: [{ name: "binary", label: "", digest: null, contentType: "application/octet-stream", url: "https://github.com/binary" }] } },
    { args: ["run", "list", "--json", "databaseId,number,headBranch"], path: "/repos/owner/repo/actions/runs", response: { workflow_runs: [{ id: 98, run_number: 4, head_branch: "live" }] }, expected: [{ databaseId: 98, number: 4, headBranch: "live" }] },
    { args: ["workflow", "list", "--json", "name,state"], path: "/repos/owner/repo/actions/workflows", response: { workflows: [{ name: "Release", state: "active" }, { name: "Old", state: "disabled_manually" }] }, expected: [{ name: "Release", state: "active" }] },
    { args: ["variable", "get", "TARGET", "--json", "value"], path: "/repos/owner/repo/actions/variables/TARGET", response: { name: "TARGET", value: "production" }, expected: { value: "production" } },
    { args: ["secret", "list", "--json", "name"], path: "/repos/owner/repo/actions/secrets", response: { secrets: [{ name: "SECRET_NAME" }] }, expected: [{ name: "SECRET_NAME" }] },
    { args: ["cache", "list", "--json", "sizeInBytes"], path: "/repos/owner/repo/actions/caches", response: { actions_caches: [{ size_in_bytes: 42 }] }, expected: [{ sizeInBytes: 42 }] },
    { args: ["label", "list", "--json", "name"], path: "/repos/owner/repo/labels", response: [{ name: "bug" }], expected: [{ name: "bug" }] },
    { args: ["ruleset", "view", "2", "--json", "name"], path: "/repos/owner/repo/rulesets/2", response: { name: "Main" }, expected: { name: "Main" } },
    { args: ["org", "list", "--json", "login"], path: "/user/orgs", response: [{ login: "team" }], expected: [{ login: "team" }] },
    { args: ["gist", "list", "--json", "id"], path: "/gists", response: [{ id: "abc" }], expected: [{ id: "abc" }] },
    { args: ["ssh-key", "list", "--json", "title"], path: "/user/keys", response: [{ title: "Laptop" }], expected: [{ title: "Laptop" }] },
    { args: ["gpg-key", "list", "--json", "id"], path: "/user/gpg_keys", response: [{ id: 8 }], expected: [{ id: 8 }] },
    { args: ["codespace", "list", "--json", "name"], path: "/user/codespaces", response: { codespaces: [{ name: "work" }] }, expected: [{ name: "work" }] },
  ];
  for (const fixture of cases) {
    const h = harness(() => json(fixture.response));
    const result = await h.run([...fixture.args, "-R", "owner/repo"]);
    assert.equal(result.exitCode, 0, `${fixture.args.join(" ")}: ${result.stderr}`);
    assert.deepEqual(JSON.parse(result.stdout), fixture.expected);
    assert.equal(new URL(h.requests[0]!.url).pathname, fixture.path);
  }
});

for (const fixture of [
  { name: "empty connection", nodes: [], required: false, error: "no checks reported" },
  { name: "empty required connection", nodes: [], required: true, error: "no checks reported" },
  { name: "nonrequired checks", nodes: [{ __typename: "CheckRun", name: "CI", status: "IN_PROGRESS", conclusion: null, isRequired: false }], required: true, error: "no required checks reported" },
  { name: "successful required check", nodes: [{ __typename: "CheckRun", name: "CI", status: "COMPLETED", conclusion: "SUCCESS", isRequired: true }], required: true, error: null },
]) {
  for (const watch of [false, true]) {
    test(`HTTP PR checks handle ${fixture.name}, watch=${watch}`, async t => {
      const sleep = t.mock.method(globalThis, "setTimeout", () => { throw new Error("unexpected watch timer"); });
      const h = harness(request => {
        if (request.url === "https://api.github.com/repos/owner/repo/pulls/123") return json(pull);
        assert.equal(request.url, "https://api.github.com/graphql");
        return json({ data: { repository: { pullRequest: { checks: { nodes: [{ commit: { statusCheckRollup: { contexts: {
          nodes: fixture.nodes, pageInfo: { hasNextPage: false, endCursor: null },
        } } } }] } } } } });
      }, { limits: { maxItems: 1, maxHttpRequests: 2 } });
      const result = await h.run(["pr", "checks", "123", "-R", "owner/repo", ...(fixture.required ? ["--required"] : []), ...(watch ? ["--watch"] : ["--json", "name,bucket"])]);
      assert.equal(sleep.mock.callCount(), 0);
      assert.equal(h.requests.length, 2);
      assert.equal(result.exitCode, fixture.error ? 1 : 0, result.stderr);
      assert.equal(result.stderr, fixture.error ? `gh: ${fixture.error} on the 'feature' branch\n` : "");
      if (!fixture.error && !watch) assert.deepEqual(JSON.parse(result.stdout), [{ name: "CI", bucket: "pass" }]);
      else assert.equal(result.stdout, fixture.error ? "" : "CI\tpass\t\n");
    });
  }
}

test("HTTP PR diff and checks use diff media type, check runs and commit statuses", async () => {
  const h = harness(request => {
    const path = new URL(request.url).pathname;
    if (request.headers.accept === "application/vnd.github.diff") return { status: 200, headers: {}, body: encoder.encode("diff --git a/file b/file\n") };
    if (path === "/graphql") return json({ data: { repository: { pullRequest: { checks: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ __typename: "CheckRun", name: "tests", status: "IN_PROGRESS", conclusion: null }, { __typename: "StatusContext", context: "deploy", state: "SUCCESS" }], pageInfo: { hasNextPage: false } } } } }] } } } } });
    return json(pull);
  });
  assert.equal((await h.run(["pr", "diff", "123", "-R", "owner/repo"])).stdout, "diff --git a/file b/file\n");
  const checks = await h.run(["pr", "checks", "123", "-R", "owner/repo", "--json", "name,bucket"]);
  assert.equal(checks.exitCode, 8, checks.stderr);
  assert.deepEqual(JSON.parse(checks.stdout), [{ name: "tests", bucket: "pending" }, { name: "deploy", bucket: "pass" }]);
});

test("HTTP mutations send their body and never update offline state, even on failure", async () => {
  const h = harness(request => request.method === "POST" ? json({ html_url: "https://github.com/owner/repo/issues/7#comment" }, {}, 201) : json({ message: "denied" }, {}, 403));
  const before = JSON.stringify([...h.backend.repos]);
  const created = await h.run(["issue", "comment", "7", "-R", "owner/repo", "--body", "Real comment"]);
  assert.equal(created.exitCode, 0, created.stderr);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(h.requests[0]!.body)), { body: "Real comment" });
  assert.equal(new URL(h.requests[0]!.url).pathname, "/repos/owner/repo/issues/7/comments");
  assert.equal((await h.run(["issue", "close", "7", "-R", "owner/repo"])).exitCode, 1);
  assert.equal(JSON.stringify([...h.backend.repos]), before);
});

test("HTTP enterprise repository hosts, byte limits, item limits and repeated pages", async () => {
  const enterprise = harness(() => json(repo));
  assert.equal((await enterprise.run(["repo", "view", "git.example.com/owner/repo", "--json", "name"])).exitCode, 0);
  assert.equal(enterprise.requests[0]?.url, "https://git.example.com/api/v3/repos/owner/repo");
  const bytes = harness(() => json(repo), { limits: { maxHttpBytes: 1 } });
  assert.match((await bytes.run(["repo", "view", "owner/repo"])).stderr, /HTTP byte limit/u);
  const output = harness(() => json(repo), { limits: { maxOutputBytes: 1 } });
  assert.match((await output.run(["repo", "view", "owner/repo"])).stderr, /output byte limit/u);
  const bounded = harness(() => json({ items: [{ path: "first" }, { path: "second" }] }), { limits: { maxItems: 1 } });
  assert.deepEqual(JSON.parse((await bounded.run(["search", "code", "needle", "--json", "path"])).stdout), [{ path: "first" }]);
  const repeated = harness(request => json({ items: [{ path: "first" }] }, { link: `<${request.url}>; rel="next"` }));
  assert.match((await repeated.run(["search", "code", "needle"])).stderr, /repeated a page/u);
});

test("HTTP API rejects prototype fields without affecting neighboring commands", async () => {
  const marker = Object.getOwnPropertyDescriptor(Object.prototype, "auditMarker");
  try {
    for (const field of ["__proto__[auditMarker]", "user[__proto__][auditMarker]", "constructor[prototype][__proto__][auditMarker]"]) {
      const h = harness(() => json(repo));
      const result = await h.run(["api", "probe", "-f", `${field}=changed`]);
      assert.equal(Reflect.get({}, "auditMarker"), marker?.value);
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /invalid field key/u);
      assert.equal(h.requests.length, 0);
      const neighbor = await h.run(["repo", "view", "owner/repo", "--json", "name"]);
      assert.equal(neighbor.exitCode, 0, neighbor.stderr);
      assert.deepEqual(JSON.parse(neighbor.stdout), { name: "repo" });
    }
  } finally {
    if (marker) Object.defineProperty(Object.prototype, "auditMarker", marker);
    else Reflect.deleteProperty(Object.prototype, "auditMarker");
  }
});

test("HTTP API keeps constructor fields, nested objects and arrays as request data", async () => {
  const marker = Object.getOwnPropertyDescriptor(Object.prototype, "auditMarker");
  try {
    const h = harness(() => json(repo));
    const result = await h.run(["api", "probe", "-f", "constructor[prototype][auditMarker]=changed",
      "-f", "user[name]=octocat", "-f", "items[]=first", "-f", "items[]=second"]);
    assert.equal(Reflect.get({}, "auditMarker"), marker?.value);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(h.requests[0]!.body)), {
      constructor: { prototype: { auditMarker: "changed" } }, user: { name: "octocat" }, items: ["first", "second"],
    });
    const neighbor = await h.run(["repo", "view", "owner/repo", "--json", "name"]);
    assert.equal(neighbor.exitCode, 0, neighbor.stderr);
    assert.deepEqual(JSON.parse(neighbor.stdout), { name: "repo" });
  } finally {
    if (marker) Object.defineProperty(Object.prototype, "auditMarker", marker);
    else Reflect.deleteProperty(Object.prototype, "auditMarker");
  }
});

test("HTTP GraphQL API pagination carries endCursor and reports GraphQL errors", async () => {
  const h = harness(request => {
    const body = JSON.parse(new TextDecoder().decode(request.body));
    assert.equal(body.variables.count, 1);
    assert.equal(body.query, "query($endCursor:String,$count:Int!){viewer{repositories(first:$count,after:$endCursor){nodes{name} pageInfo{hasNextPage endCursor}}}}");
    const second = body.variables.endCursor === "cursor1";
    return json({ data: { viewer: { repositories: { nodes: [{ name: second ? "second" : "first" }], pageInfo: { hasNextPage: !second, endCursor: second ? "cursor2" : "cursor1" } } } } });
  });
  const result = await h.run(["api", "graphql", "-f", "query=query($endCursor:String,$count:Int!){viewer{repositories(first:$count,after:$endCursor){nodes{name} pageInfo{hasNextPage endCursor}}}}", "-F", "count=1", "--paginate", "--slurp"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(h.requests.length, 2);
  assert.equal(JSON.parse(result.stdout).length, 2);
  const error = harness(() => json({ errors: [{ message: "Resource not accessible" }] }));
  const failed = await error.run(["api", "graphql", "-f", "query={viewer{login}}"]);
  assert.equal(failed.exitCode, 1);
  assert.match(failed.stderr, /Resource not accessible/u);
});

test("HTTP API cannot invent repository placeholders or ignore cancellation", async () => {
  const h = harness(() => json(repo));
  const result = await h.run(["api", "repos/{owner}/{repo}"]);
  assert.equal(result.exitCode, 1);
  assert.equal(h.requests.length, 0);
  const controller = new AbortController();
  const cancelled = harness(() => { controller.abort(); return json(repo); });
  await assert.rejects(cancelled.run(["api", "repos/owner/repo", "--silent"], controller.signal), { name: "AbortError" });
});

test("HTTP nested PR JSON matches native gh and paginates GraphQL connections", async () => {
  const h = harness(request => {
    if (!request.url.endsWith("/graphql")) return json(pull);
    const body = JSON.parse(new TextDecoder().decode(request.body));
    assert.deepEqual(body.variables, { owner: "owner", name: "repo", number: 123 });
    if (body.query.includes('after:"next"')) return json({ data: { repository: { pullRequest: { files: { nodes: [{ path: "second", additions: 0, deletions: 2, changeType: "DELETED" }], pageInfo: { hasNextPage: false } } } } } });
    return json({ data: { repository: { pullRequest: {
      author: { __typename: "User", id: "U_1", login: "human", name: "Human" },
      headRepository: { id: "R_1", name: "repo", nameWithOwner: "owner/repo" },
      reviewDecision: "APPROVED",
      files: { nodes: [{ path: "first", additions: 1, deletions: 0, changeType: "ADDED" }], pageInfo: { hasNextPage: true, endCursor: "next" } },
      commits: { nodes: [{ commit: { oid: "abc", messageHeadline: "Fix", messageBody: "Body", committedDate: "today", authoredDate: "yesterday", authors: { nodes: [{ name: "Human", email: "h@example.com", user: { id: "U_1", login: "human" } }] } } }], pageInfo: { hasNextPage: false } },
      statusCheckRollup: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ __typename: "CheckRun", name: "test", checkSuite: { workflowRun: { workflow: { name: "CI" } } }, status: "COMPLETED", conclusion: "SUCCESS", startedAt: "today", completedAt: "today", detailsUrl: "https://github.com/check" }], pageInfo: { hasNextPage: false } } } } }] },
    } } } });
  });
  const result = await h.run(["pr", "view", "123", "-R", "owner/repo", "--json", "author,headRepository,reviewDecision,files,commits,statusCheckRollup"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    author: { id: "U_1", is_bot: false, login: "human", name: "Human" }, headRepository: { id: "R_1", name: "repo", nameWithOwner: "owner/repo" }, reviewDecision: "APPROVED",
    files: [{ path: "first", additions: 1, deletions: 0, changeType: "ADDED" }, { path: "second", additions: 0, deletions: 2, changeType: "DELETED" }],
    commits: [{ oid: "abc", messageHeadline: "Fix", messageBody: "Body", committedDate: "today", authoredDate: "yesterday", authors: [{ name: "Human", email: "h@example.com", id: "U_1", login: "human" }] }],
    statusCheckRollup: [{ __typename: "CheckRun", name: "test", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "today", completedAt: "today", detailsUrl: "https://github.com/check" }],
  });
  assert.equal(h.requests.length, 3);
});

test("HTTP GraphQL output uses native bot, empty enum and reaction shapes", async () => {
  const h = harness(request => request.url.endsWith("/graphql") ? json({ data: { repository: { pullRequest: {
    author: { __typename: "Bot", login: "robot" }, reviewDecision: null,
    comments: { nodes: [{ id: "C_1", body: "Comment", author: { login: "robot" }, minimizedReason: null, reactionGroups: [{ content: "HEART", users: { totalCount: 0 } }] }] },
    reviews: { nodes: [{ id: "R_1", body: "Review", reactionGroups: [{ content: "HEART", users: { totalCount: 1 } }, { content: "LAUGH", users: { totalCount: 0 } }] }] },
  } } } }) : json(pull));
  const result = await h.run(["pr", "view", "123", "-R", "owner/repo", "--json", "author,reviewDecision,comments,reviews"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.deepEqual(data.author, { is_bot: true, login: "app/robot" });
  assert.equal(data.reviewDecision, "");
  assert.equal(data.comments[0].minimizedReason, "");
  assert.deepEqual(data.comments[0].reactionGroups, []);
  assert.deepEqual(data.reviews[0].reactionGroups, [{ content: "HEART", users: { totalCount: 1 } }]);
});

test("HTTP rejects unsupported flags before any request or mutation", async () => {
  for (const args of [["repo", "edit", "-R", "owner/repo", "--unknown-option"], ["pr", "list", "-R", "owner/repo", "--json", "invented"]]) {
    const h = harness(() => json([]));
    const result = await h.run(args);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(h.requests.length, 0);
  }
});

test("HTTP search results preserve native search-specific repository, author and lowercase state", async () => {
  const h = harness(() => json({ items: [{ number: 7, state: "open", user: { node_id: "U_1", login: "human", type: "User", html_url: "https://github.com/human" }, repository_url: "https://api.github.com/repos/owner/repo", labels: [{ node_id: "L_1", name: "bug", description: null, color: "aabbcc" }] }] }));
  const result = await h.run(["search", "issues", "bug", "--repo", "owner/repo", "--json", "number,state,author,repository,labels"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ number: 7, state: "open", author: { id: "U_1", login: "human", type: "User", url: "https://github.com/human", is_bot: false }, repository: { name: "repo", nameWithOwner: "owner/repo" }, labels: [{ id: "L_1", name: "bug", description: "", color: "aabbcc" }] }]);
});

test("HTTP required checks use GitHub policy and native check buckets", async () => {
  const h = harness(request => {
    if (!request.url.endsWith("/graphql")) return json(pull);
    const body = JSON.parse(new TextDecoder().decode(request.body));
    assert.ok(body.query.includes('isRequired(pullRequestId:"PR_live")'));
    return json({ data: { repository: { pullRequest: { checks: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [
      { __typename: "CheckRun", name: "optional", status: "COMPLETED", conclusion: "FAILURE", isRequired: false },
      { __typename: "CheckRun", name: "required", status: "COMPLETED", conclusion: "SKIPPED", isRequired: true, checkSuite: { workflowRun: { event: "pull_request", workflow: { name: "CI" } } } },
    ], pageInfo: { hasNextPage: false } } } } }] } } } } });
  });
  const result = await h.run(["pr", "checks", "123", "-R", "owner/repo", "--required", "--json", "name,state,bucket,event,workflow"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ name: "required", state: "SKIPPED", bucket: "skipping", event: "pull_request", workflow: "CI" }]);
});

test("HTTP list limits count matching issues rather than pull requests", async () => {
  const h = harness(request => new URL(request.url).searchParams.has("page") ? json([{ number: 2, state: "open", title: "Issue" }]) : json([{ number: 1, pull_request: { url: "pull" }, state: "open" }], { link: '<https://api.github.com/repos/owner/repo/issues?page=2>; rel="next"' }));
  const result = await h.run(["issue", "list", "-R", "owner/repo", "--limit", "1", "--json", "number"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ number: 2 }]);
  assert.equal(h.requests.length, 2);
});

test("HTTP repository resolution never invents an owner", async () => {
  const h = harness(() => json(repo));
  const result = await h.run(["repo", "view", "repo"]);
  assert.equal(result.exitCode, 1);
  assert.equal(h.requests.length, 0);
});

test("HTTP PR creation uses explicit remote branches without a local Git repository", async () => {
  const h = harness(() => json(pull, {}, 201));
  const result = await h.run(["pr", "create", "-R", "owner/repo", "--head", "feature", "--base", "live-branch", "--title", "Live PR", "--body", "From GitHub", "--draft"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(h.requests[0]?.method, "POST");
  assert.deepEqual(JSON.parse(new TextDecoder().decode(h.requests[0]!.body)), { title: "Live PR", body: "From GitHub", head: "feature", base: "live-branch", draft: true });
});

test("HTTP API joins raw array pages and preserves per-page jq and slurp", async () => {
  const h = harness(request => new URL(request.url).searchParams.has("page") ? json([{ n: 2 }]) : json([{ n: 1 }], { link: '<https://api.github.com/items?page=2>; rel="next"' }));
  const raw = await h.run(["api", "items", "--paginate"]);
  assert.equal(raw.exitCode, 0, raw.stderr);
  assert.deepEqual(JSON.parse(raw.stdout), [{ n: 1 }, { n: 2 }]);
  assert.equal(new URL(h.requests[0]!.url).searchParams.get("per_page"), "100");
  assert.equal((await h.run(["api", "items", "--paginate", "--jq", ".[0].n"])).stdout, "1\n2\n");
  assert.deepEqual(JSON.parse((await h.run(["api", "items", "--paginate", "--slurp"])).stdout), [[{ n: 1 }], [{ n: 2 }]]);
});

test("HTTP empty search results accept the fixed field schema and reject invalid fields", async () => {
  const h = harness(() => json({ items: [] }));
  const empty = await h.run(["search", "code", "missing", "--json", "path,repository,textMatches"]);
  assert.equal(empty.exitCode, 0, empty.stderr);
  assert.equal(empty.stdout, "[]\n");
  const invalid = await h.run(["search", "code", "missing", "--json", "invented"]);
  assert.equal(invalid.exitCode, 1);
  assert.match(invalid.stderr, /Unknown JSON field/u);
});

test("HTTP repository lists enrich nested native JSON fields", async () => {
  const h = harness(request => request.url.endsWith('/graphql')
    ? json({ data: { repository: { owner: { id: 'U_live', login: 'owner' }, languages: { edges: [{ size: 20, node: { name: 'TypeScript' } }], pageInfo: { hasNextPage: false } } } } })
    : json([repo]));
  const result = await h.run(['repo', 'list', 'owner', '--json', 'name,owner,languages']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ name: 'repo', owner: { id: 'U_live', login: 'owner' }, languages: [{ size: 20, node: { name: 'TypeScript' } }] }]);
  assert.equal(h.requests.length, 2);
});

test("HTTP web output requires an actual browser capability", async () => {
  const h = harness(() => json(repo));
  const result = await h.run(['repo', 'view', 'owner/repo', '--web']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /browser/u);
  assert.equal(result.stdout, '');
});

test("HTTP workflow inputs preserve commas and JSON input is accepted", async () => {
  const h = harness(request => {
    assert.deepEqual(JSON.parse(new TextDecoder().decode(request.body)), { ref: 'main', inputs: { greeting: 'hello,world', next: 'yes' } });
    return { status: 204, headers: {}, body: new Uint8Array() };
  });
  const result = await h.run(['workflow', 'run', 'ci.yml', '-R', 'owner/repo', '--ref', 'main', '-f', 'greeting=hello,world', '-F', 'next=yes']);
  assert.equal(result.exitCode, 0, result.stderr);
  const empty = harness(request => {
    assert.deepEqual(JSON.parse(new TextDecoder().decode(request.body)), { ref: 'main', inputs: {} });
    return { status: 204, headers: {}, body: new Uint8Array() };
  });
  const resultJson = await empty.run(['workflow', 'run', 'ci.yml', '-R', 'owner/repo', '--ref', 'main', '--json'], undefined, '{}');
  assert.equal(resultJson.exitCode, 0, resultJson.stderr);
});

test("HTTP cache delete all fetches every page before deleting", async () => {
  const h = harness(request => {
    const url = new URL(request.url);
    if (request.method === 'DELETE') return { status: 204, headers: {}, body: new Uint8Array() };
    return url.searchParams.has('page') ? json({ actions_caches: [{ id: 2 }] })
      : json({ actions_caches: [{ id: 1 }] }, { link: '<https://api.github.com/repos/owner/repo/actions/caches?page=2>; rel="next"' });
  });
  const result = await h.run(['cache', 'delete', '--all', '-R', 'owner/repo']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(h.requests.filter(request => request.method === 'DELETE').map(request => new URL(request.url).pathname), ['/repos/owner/repo/actions/caches/1', '/repos/owner/repo/actions/caches/2']);
});

test("HTTP cache bulk deletion rejects item exhaustion before any mutation", async () => {
  const h = harness(() => json({ actions_caches: [{ id: 1 }, { id: 2 }] }), { limits: { maxItems: 1 } });
  const result = await h.run(['cache', 'delete', '--all', '-R', 'owner/repo']);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /maxItems/u);
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0]?.method, 'GET');
});

test("HTTP repository filters run before limits and retain native flags", async () => {
  const h = harness(request => {
    const url = new URL(request.url);
    return url.searchParams.has('page') ? json([{ ...repo, language: 'TypeScript', topics: ['portable'], fork: false, archived: false }]) : json([{ ...repo, fork: true }], { link: '<https://api.github.com/users/owner/repos?page=2>; rel="next"' });
  });
  const result = await h.run(['repo', 'list', 'owner', '--source', '--private', '--no-archived', '-l', 'TypeScript', '--topic', 'portable', '--limit', '1', '--json', 'name']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ name: 'repo' }]);
  assert.equal(h.requests.length, 2);
});

test("HTTP repository edits address positional repos and preserve topics and false flags", async () => {
  const h = harness(request => {
    assert.ok(request.url.startsWith('https://api.github.com/repos/owner/repo'));
    if (request.method === 'GET') return json({ names: ['keep', 'remove'] });
    const body = JSON.parse(new TextDecoder().decode(request.body));
    if (request.method === 'PUT') assert.deepEqual(body, { names: ['keep', 'new'] });
    else assert.deepEqual(body, { description: 'Updated', allow_auto_merge: true, allow_squash_merge: false, is_template: true, visibility: 'internal' });
    return json(repo);
  });
  const result = await h.run(['repo', 'edit', 'owner/repo', '-d', 'Updated', '--enable-auto-merge', '--enable-squash-merge=false', '--template', '--visibility', 'internal', '--add-topic', 'new', '--remove-topic', 'remove']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(h.requests.map(request => request.method), ['PATCH', 'GET', 'PUT']);
});

test("HTTP PR checks watch observes real transitions and exits on failures", async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let polls = 0;
  const h = harness(request => request.url.endsWith('/graphql') ? json({ data: { repository: { pullRequest: { checks: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ __typename: 'CheckRun', name: 'CI', status: ++polls === 1 ? 'IN_PROGRESS' : 'COMPLETED', conclusion: polls === 1 ? null : 'FAILURE' }], pageInfo: { hasNextPage: false } } } } }] } } } } }) : json(pull));
  const pending = h.run(['pr', 'checks', '123', '-R', 'owner/repo', '--watch', '--interval', '1']);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(1000);
  const result = await pending;
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(polls, 2);
  assert.match(result.stdout, /pending/u);
  assert.match(result.stdout, /fail/u);
});

test("HTTP check watches stop at request budgets and abort pending waits", async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reply = (request: GhHttpRequest) => request.url.endsWith('/graphql') ? json({ data: { repository: { pullRequest: { checks: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ __typename: 'StatusContext', context: 'CI', state: 'PENDING' }], pageInfo: { hasNextPage: false } } } } }] } } } } }) : json(pull);
  const bounded = harness(reply, { limits: { maxHttpRequests: 2 } });
  const limited = await bounded.run(['pr', 'checks', '123', '-R', 'owner/repo', '--watch']);
  assert.equal(limited.exitCode, 1);
  assert.match(limited.stderr, /request limit/u);
  const controller = new AbortController();
  const h = harness(reply);
  const pending = h.run(['pr', 'checks', '123', '-R', 'owner/repo', '--watch'], controller.signal);
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test("HTTP issue edits use label/assignee endpoints and resolve real milestones", async () => {
  const h = harness(request => {
    if (request.method === 'GET') return json([{ number: 4, title: 'Release' }]);
    if (new URL(request.url).pathname.endsWith('/labels')) return json([{ name: 'bug' }]);
    return { status: 204, headers: {}, body: new Uint8Array() };
  });
  const result = await h.run(['issue', 'edit', '123', '-R', 'owner/repo', '--add-label', 'bug', '--remove-label', 'old', '--add-assignee', 'alice', '--remove-assignee', 'bob', '--milestone', 'Release']);
  assert.equal(result.exitCode, 0, result.stderr);
  const writes = h.requests.filter(request => request.method !== 'GET').map(request => ({ path: new URL(request.url).pathname, method: request.method, body: request.body.length ? JSON.parse(new TextDecoder().decode(request.body)) : null }));
  assert.deepEqual(writes, [
    { path: '/repos/owner/repo/issues/123', method: 'PATCH', body: { milestone: 4 } },
    { path: '/repos/owner/repo/issues/123/labels', method: 'POST', body: { labels: ['bug'] } },
    { path: '/repos/owner/repo/issues/123/labels/old', method: 'DELETE', body: null },
    { path: '/repos/owner/repo/issues/123/assignees', method: 'POST', body: { assignees: ['alice'] } },
    { path: '/repos/owner/repo/issues/123/assignees', method: 'DELETE', body: { assignees: ['bob'] } },
  ]);
});

test("HTTP comment edit/delete selects the authenticated user's latest comment", async () => {
  const h = harness(request => {
    const path = new URL(request.url).pathname;
    if (path === '/user') return json({ login: 'alice' });
    if (request.method === 'GET') return json([{ id: 1, user: { login: 'alice' }, created_at: '2026-01-01' }, { id: 2, user: { login: 'bob' }, created_at: '2026-01-02' }, { id: 3, user: { login: 'alice' }, created_at: '2026-01-03' }]);
    assert.equal(path, '/repos/owner/repo/issues/comments/3');
    return { status: 204, headers: {}, body: new Uint8Array() };
  });
  for (const args of [['--edit-last', '-b', 'Updated'], ['--delete-last', '--yes']]) {
    const result = await h.run(['issue', 'comment', '123', '-R', 'owner/repo', ...args]);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  assert.deepEqual(h.requests.filter(request => request.method !== 'GET').map(request => request.method), ['PATCH', 'DELETE']);
});

test("HTTP auto-merge uses server node IDs and never merges immediately", async () => {
  const h = harness(request => {
    if (request.method === 'GET') return json(pull);
    const body = JSON.parse(new TextDecoder().decode(request.body));
    assert.ok(body.query.includes('enablePullRequestAutoMerge'));
    assert.deepEqual(body.variables.input, { pullRequestId: 'PR_live', mergeMethod: 'SQUASH' });
    return json({ data: { enablePullRequestAutoMerge: { pullRequest: { id: 'PR_live' } } } });
  });
  const result = await h.run(['pr', 'merge', '123', '-R', 'owner/repo', '--auto', '--squash']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(h.requests.length, 2);
});

test("HTTP close comments and branch deletion change the intended remote objects", async () => {
  const h = harness(request => request.method === 'GET' ? json(pull) : { status: 204, headers: {}, body: new Uint8Array() });
  const result = await h.run(['pr', 'close', '123', '-R', 'owner/repo', '-c', 'Closing', '-d']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(h.requests.filter(request => request.method !== 'GET').map(request => [request.method, new URL(request.url).pathname]), [
    ['POST', '/repos/owner/repo/issues/123/comments'], ['PATCH', '/repos/owner/repo/pulls/123'], ['DELETE', '/repos/owner/repo/git/refs/heads/feature'],
  ]);
});

test("HTTP branch cleanup refuses cross-repository and default branches before mutation", async () => {
  for (const headRepo of [{ ...repo, full_name: 'fork/repo' }, { ...repo, default_branch: 'feature' }]) {
    const h = harness(() => json({ ...pull, head: { ...pull.head, repo: headRepo } }));
    const result = await h.run(['pr', 'merge', '123', '-R', 'owner/repo', '--delete-branch']);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /default branch|fork branch/u);
    assert.equal(h.requests.some(request => request.method !== 'GET'), false);
  }
});

test("HTTP empty edits and conflicting metadata fail without simulated success", async () => {
  const h = harness(() => { throw new Error('unexpected request'); });
  for (const args of [['issue', 'edit', '123'], ['repo', 'edit'], ['pr', 'edit', '123', '--milestone', 'Release', '--remove-milestone', '--title', 'Changed']]) {
    const result = await h.run([...args, '-R', 'owner/repo']);
    assert.equal(result.exitCode, 1);
    assert.equal(h.requests.length, 0);
  }
});

test("HTTP gist filters and file selection preserve existing flags", async () => {
  const h = harness(request => new URL(request.url).pathname === '/gists'
    ? json([{ id: 'private', public: false }, { id: 'public', public: true }])
    : json({ files: { 'a.txt': { filename: 'a.txt', content: 'A' }, 'b.txt': { filename: 'b.txt', content: 'B' } } }));
  const listing = await h.run(['gist', 'list', '--public', '--limit', '1', '--json', 'id']);
  assert.equal(listing.exitCode, 0, listing.stderr);
  assert.deepEqual(JSON.parse(listing.stdout), [{ id: 'public' }]);
  const view = await h.run(['gist', 'view', 'public', '-f', 'b.txt', '--raw']);
  assert.equal(view.exitCode, 0, view.stderr);
  assert.equal(view.stdout, 'B\n');
  const files = await h.run(['gist', 'view', 'public', '--files']);
  assert.equal(files.exitCode, 0, files.stderr);
  assert.equal(files.stdout, 'a.txt\nb.txt\n');
});

test("HTTP label force updates an existing label and projects native list fields", async () => {
  const h = harness(request => request.method === 'GET' ? json([{ node_id: 'LA_1', name: 'bug', default: true }]) : json({ name: 'bug' }));
  const update = await h.run(['label', 'create', 'bug', '-R', 'owner/repo', '-c', 'aabbcc', '--force']);
  assert.equal(update.exitCode, 0, update.stderr);
  assert.equal(h.requests.at(-1)?.method, 'PATCH');
  const listing = await h.run(['label', 'list', '-R', 'owner/repo', '--json', 'id,isDefault']);
  assert.equal(listing.exitCode, 0, listing.stderr);
  assert.deepEqual(JSON.parse(listing.stdout), [{ id: 'LA_1', isDefault: true }]);
});

test("HTTP ruleset organization scopes and codespace selectors keep native flags", async () => {
  const h = harness(request => {
    const url = new URL(request.url);
    if (url.pathname === '/orgs/team/rulesets') {
      assert.equal(url.searchParams.get('includes_parents'), 'false');
      return json([{ id: 8, name: 'Protected', enforcement: 'active' }]);
    }
    assert.equal(url.pathname, '/user/codespaces/example/stop');
    assert.equal(request.method, 'POST');
    return { status: 204, headers: {}, body: new Uint8Array() };
  });
  const rules = await h.run(['ruleset', 'list', '-o', 'team', '--parents=false', '--json', 'id']);
  assert.equal(rules.exitCode, 0, rules.stderr);
  assert.deepEqual(JSON.parse(rules.stdout), [{ id: 8 }]);
  const stop = await h.run(['codespace', 'stop', '-c', 'example']);
  assert.equal(stop.exitCode, 0, stop.stderr);
});

test("HTTP Codespace JSON matches native names and accepts empty lists", async () => {
  const raw = { name: 'example', display_name: 'Work', state: 'Available', owner: { login: 'alice' }, repository: { full_name: 'owner/repo' }, machine: { name: 'standard' }, git_status: { ref: 'topic', has_unpushed_changes: true, has_uncommitted_changes: false, ahead: 1, behind: 0 }, created_at: 'today' };
  for (const codespaces of [[raw], []]) {
    const h = harness(() => json({ codespaces }));
    const result = await h.run(['codespace', 'list', '--json', 'displayName,owner,repository,machineName,gitStatus,createdAt']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), codespaces.length ? [{ displayName: 'Work', owner: 'alice', repository: 'owner/repo', machineName: 'standard', gitStatus: { ref: 'topic', hasUnpushedChanges: true, hasUncommittedChanges: false, ahead: 1, behind: 0 }, createdAt: 'today' }] : []);
  }
});

// Request expectations follow cli/cli v2.67.0 pkg/cmd/api/{api,fields,http}.go.
test("HTTP API keeps input bytes and puts fields in the URL query", async () => {
  for (const input of ["-", "payload.json"]) {
    for (const method of [undefined, "PATCH", "GET"]) {
      const h = harness(() => json({ accepted: true }));
      const body = ' {"title":"unchanged"}\n';
      await writeFuseFile(h.fs, "/payload.json", encoder.encode(body));
      const result = await h.run([
        "api", "items?existing=keep&name=old", "--input", input,
        "-f", "name=a & b", "-F", "count=2", "-F", "enabled=true",
        "-F", "labels[]=one", "-F", "labels[]=two", "-F", "empty=null",
        ...(method ? ["-X", method] : []),
      ], undefined, body);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, '{"accepted":true}');
      assert.equal(result.stderr, "");
      assert.equal(h.requests.length, 1);
      const request = h.requests[0]!;
      assert.equal(request.method, method ?? "POST");
      assert.deepEqual([...new URL(request.url).searchParams], [
        ["existing", "keep"], ["name", "old"], ["name", "a & b"],
        ["count", "2"], ["enabled", "true"], ["labels[]", "one"],
        ["labels[]", "two"], ["empty", ""],
      ]);
      assert.deepEqual(request.body, encoder.encode(body));
    }
  }
});

test("HTTP API expands typed field placeholders but leaves raw fields and file contents literal", async () => {
  const h = harness(() => json({ accepted: true }));
  await mkdirFusePath(h.fs, "/.git", { recursive: true });
  await writeFuseFile(h.fs, "/.git/HEAD", encoder.encode("ref: refs/heads/feature/api\n"));
  await writeFuseFile(h.fs, "/literal", encoder.encode("{owner}/{repo}/{branch}"));
  const result = await h.run([
    "api", "repos/{owner}/{repo}", "-R", "acme/project",
    "-F", "name={owner}/{repo}/{branch}", "-F", "repeated={owner}/{owner}",
    "-f", "raw={owner}/{repo}/{branch}", "-F", "file=@literal", "-F", "count=2",
  ]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '{"accepted":true}');
  assert.equal(result.stderr, "");
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0]!.url, "https://api.github.com/repos/acme/project");
  assert.deepEqual(JSON.parse(new TextDecoder().decode(h.requests[0]!.body)), {
    raw: "{owner}/{repo}/{branch}", name: "acme/project/feature/api", repeated: "acme/acme",
    file: "{owner}/{repo}/{branch}", count: 2,
  });
});

test("HTTP API typed placeholders require repository and branch context", async () => {
  for (const args of [["-F", "name={owner}/{repo}"], ["-R", "acme/project", "-F", "name={branch}"]]) {
    const h = harness(() => json({}));
    const result = await h.run(["api", "items", ...args]);
    assert.equal(result.exitCode, 1);
    assert.notEqual(result.stderr, "");
    assert.equal(result.stdout, "");
    assert.equal(h.requests.length, 0);
  }
});

for (const flag of ["-F", "-f", "--field", "--raw-field"]) {
  test(`HTTP API rejects ${flag} scalar fields without an equals sign before requesting`, async () => {
    const h = harness(() => json({}));
    const result = await h.run(["api", "probe", flag, "missing"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, 'gh: invalid key: "missing"\n');
    assert.equal(h.requests.length, 0);
  });
}

test("HTTP API creates empty arrays for markers and typed null while retaining empty strings", async () => {
  for (const flag of ["-F", "-f"]) {
    const h = harness(() => json({}));
    const result = await h.run([
      "api", "items", flag, "labels[]", flag, "nested[values][]",
      flag, "name=", flag, "strings[]=", "-F", "nulls[]=null", "-F", "count=2",
    ]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "{}");
    assert.equal(result.stderr, "");
    assert.equal(h.requests.length, 1);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(h.requests[0]!.body)), {
      labels: [], nested: { values: [] }, name: "", strings: [""], nulls: [], count: 2,
    });
  }
});

test("HTTP API sends ordinary POST fields as JSON and explicit GET fields as a query", async () => {
  for (const method of ["POST", "GET"]) {
    const h = harness(() => json({}));
    const result = await h.run(["api", "items", "-X", method, "-f", "name=kept", "-F", "count=2"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "{}");
    assert.equal(h.requests.length, 1);
    const request = h.requests[0]!;
    assert.equal(request.method, method);
    if (method === "POST") {
      assert.equal(request.url, "https://api.github.com/items");
      assert.deepEqual(JSON.parse(new TextDecoder().decode(request.body)), { name: "kept", count: 2 });
    } else {
      assert.deepEqual([...new URL(request.url).searchParams], [["name", "kept"], ["count", "2"]]);
      assert.equal(request.body.length, 0);
    }
  }
});

test("HTTP api preview headers", async () => {
  const h = harness(() => json({ ok: true }));
  const result = await h.run(["api", "user", "-p", "cors,scarlet-witch", "--preview", "squirrel-girl"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(h.requests[0]?.headers.accept, "application/vnd.github.cors-preview+json, application/vnd.github.scarlet-witch-preview, application/vnd.github.squirrel-girl-preview");
  assert.equal(result.stdout, '{"ok":true}');
});

test("HTTP api cache expiry and request identity", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const h = harness(() => json({ call: h.requests.length }));
  const args = ["api", "user", "--cache", "1m30s"];
  assert.equal((await h.run(args)).stdout, '{"call":1}');
  assert.equal((await h.run(args)).stdout, '{"call":1}');
  assert.equal(h.requests.length, 1);
  t.mock.timers.tick(90_001);
  assert.equal((await h.run(args)).stdout, '{"call":2}');
  assert.equal((await h.run([...args, "-H", "Accept: custom"])).stdout, '{"call":3}');
  assert.equal((await h.run(["api", "user"])).stdout, '{"call":4}');
  assert.equal((await h.run(["api", "user", "--cache", "tomorrow"])).exitCode, 1);
  assert.equal(h.requests.length, 4);
});

test("HTTP api verbose diagnostics", async () => {
  const h = harness(() => json({ ok: true }, { "content-type": "application/json" }));
  const result = await h.run(["api", "user", "--verbose"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  for (const expected of ["> GET /user", "< HTTP/2.0 200", "< content-type: application/json", '{"ok":true}']) {
    assert.ok(result.stdout.includes(expected), result.stdout);
  }
});

test("HTTP api rejects output conflicts", async () => {
  const options = [["--jq", "."], ["--template", "{{.}}"], ["--silent"], ["--verbose"]];
  const h = harness(() => json({}));
  for (let i = 0; i < options.length; i++) {
    for (let j = i + 1; j < options.length; j++) {
      const result = await h.run(["api", "user", ...options[i]!, ...options[j]!]);
      assert.equal(result.exitCode, 1, options[i] + " " + options[j]);
      assert.ok(result.stderr.includes("only one"), result.stderr);
    }
  }
  assert.equal(h.requests.length, 0);
});

test("HTTP api cache does not reuse errors or different request bodies", async () => {
  const h = harness(() => h.requests.length === 1 ? json({ message: "retry" }, {}, 503) : json({ call: h.requests.length }));
  const args = ["api", "graphql", "--cache", "1h", "-f", "query=query { viewer { login } }"];
  assert.equal((await h.run(args)).exitCode, 1);
  assert.equal((await h.run(args)).stdout, '{"call":2}');
  assert.equal((await h.run(args)).stdout, '{"call":2}');
  assert.equal((await h.run([...args, "-F", "page=2"])).stdout, '{"call":3}');
});

test("HTTP api cached responses obey the current invocation budget", async () => {
  const h = harness(() => json([1, 2], { link: '<https://api.github.com/user?page=2>; rel="next"' }), { limits: { maxHttpRequests: 1 } });
  assert.equal((await h.run(["api", "user?per_page=100", "--cache", "1h"])).exitCode, 0);
  const result = await h.run(["api", "user", "--cache", "1h", "--paginate"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("HTTP request limit"), result.stderr);
  assert.equal(h.requests.length, 1);
});

test("invalid flags fail before HTTP requests, including API mutations", async () => {
  const h = harness(() => json({ ok: true }));
  for (const args of [
    ["api", "repos/owner/repo/issues", "-f", "title=Title", "--unknown=value"],
    ["api", "user", "-z"],
    ["pr", "create", "-R", "owner/repo", "-t", "Title", "--draft=garbage"],
    ["issue", "list", "-R", "owner/repo", "--limit", "12garbage"],
  ]) {
    const result = await h.run(args);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("unknown") || result.stderr.includes("invalid value"), result.stderr);
    assert.equal(h.requests.length, 0);
  }
  const result = await h.run(["api", "user", "--include=false"]);
  assert.deepEqual(result, { exitCode: 0, stdout: '{"ok":true}', stderr: "" });
  assert.equal(h.requests.length, 1);
});

// Recorded contract: cli/cli v2.67.0 run/rerun and workflow/shared.
test("HTTP rerun supports job selection and debug while retaining ordinary and failed reruns", async () => {
  for (const [args, endpoint, debug] of [
    [["42"], "runs/42/rerun", false],
    [["42", "--failed"], "runs/42/rerun-failed-jobs", false],
    [["42", "--failed", "--debug"], "runs/42/rerun-failed-jobs", true],
    [["42", "-d"], "runs/42/rerun", true],
    [["--job", "73", "--debug"], "jobs/73/rerun", true],
    [["42", "-j", "73", "--failed", "--debug=false"], "jobs/73/rerun", false],
  ] as const) {
    const h = harness(() => json({}));
    const result = await h.run(["run", "rerun", ...args, "-R", "owner/repo"]);
    assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
    const writes = h.requests.filter(request => request.method === "POST");
    assert.equal(writes.length, 1);
    assert.equal(new URL(writes[0]!.url).pathname, `/repos/owner/repo/actions/${endpoint}`);
    assert.equal(new TextDecoder().decode(writes[0]!.body), debug ? '{"enable_debug_logging":true}' : "");
  }
});

test("HTTP workflow names resolve across pages for workflow operations and run filters", async () => {
  for (const args of [
    ["workflow", "view", "build checks", "--json", "id,name"],
    ["workflow", "run", "build checks", "--ref", "main"],
    ["workflow", "enable", "build checks"],
    ["workflow", "disable", "build checks"],
    ["run", "list", "-w", "build checks", "--json", "databaseId"],
  ]) {
    const h = harness(request => {
      const url = new URL(request.url);
      if (url.pathname.endsWith("/workflows")) return url.searchParams.has("page")
        ? json({ workflows: [{ id: 88, name: "Build Checks", state: "active" }] })
        : json({ workflows: [{ id: 1, name: "Other", state: "active" }] }, { link: '<https://api.github.com/repos/owner/repo/actions/workflows?page=2>; rel="next"' });
      assert.ok(url.pathname.startsWith("/repos/owner/repo/actions/workflows/88"), url.pathname);
      return json(args[0] === "run" ? { workflow_runs: [{ id: 42 }] } : { id: 88, name: "Build Checks" });
    });
    const result = await h.run([...args, "-R", "owner/repo"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, args[1] === "view" ? JSON.stringify({ id: 88, name: "Build Checks" }, null, 2) + "\n" : args[0] === "run" ? JSON.stringify([{ databaseId: 42 }], null, 2) + "\n" : "");
    assert.equal(h.requests.length, 3);
  }
});

test("HTTP workflow ID and file selectors retain direct routing", async () => {
  for (const selector of ["88", "build.yml", "Build.YAML"]) {
    const h = harness(() => json({}));
    assert.equal((await h.run(["workflow", "run", selector, "--ref", "main", "-R", "owner/repo"])).exitCode, 0);
    assert.equal(h.requests.length, 1);
    assert.equal(new URL(h.requests[0]!.url).pathname, `/repos/owner/repo/actions/workflows/${selector}/dispatches`);
  }
});

for (const flag of ["--json", "-f", "-F"]) {
  test(`HTTP workflow dispatch preserves own input names from ${flag}`, async () => {
    const prototype = Object.getOwnPropertyDescriptors(Object.prototype);
    const inputs = JSON.parse('{"__proto__":"hello","constructor":"build","normal":"value"}');
    const args = flag === "--json" ? [flag] : Object.entries(inputs).flatMap(([key, value]) => [flag, `${key}=${value}`]);
    const h = harness(() => json({}));
    const result = await h.run(["workflow", "run", "5", "--ref", "main", "-R", "owner/repo", ...args], undefined, flag === "--json" ? JSON.stringify(inputs) : "");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(h.requests.length, 1);
    const request = h.requests[0]!;
    assert.equal(request.method, "POST");
    assert.equal(request.url, "https://api.github.com/repos/owner/repo/actions/workflows/5/dispatches");
    const body = JSON.parse(new TextDecoder().decode(request.body));
    assert.deepEqual(body, { ref: "main", inputs });
    assert.ok(Object.hasOwn(body.inputs, "__proto__"));
    assert.equal(Object.getPrototypeOf(body.inputs), Object.prototype);
    assert.deepEqual(Object.getOwnPropertyDescriptors(Object.prototype), prototype);
  });
}

test("HTTP workflow JSON inputs retain scalar types and override fields", async () => {
  const inputs = JSON.parse('{"__proto__":{"workflowMarker":true},"constructor":false,"normal":7,"empty":null}');
  const h = harness(() => json({}));
  const result = await h.run(["workflow", "run", "5", "--ref", "main", "-R", "owner/repo", "-f", "normal=old", "--json"], undefined, JSON.stringify(inputs));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(h.requests.length, 1);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(h.requests[0]!.body)), { ref: "main", inputs });
  assert.equal(Object.hasOwn(Object.prototype, "workflowMarker"), false);
});

test("HTTP workflow rejects invalid inputs and exhausted budgets before dispatch", async () => {
  for (const { args, stdin, limits } of [
    { args: ["--json"], stdin: "{", limits: {} },
    { args: ["--json"], stdin: "[]", limits: {} },
    { args: ["--json"], stdin: "null", limits: {} },
    { args: ["-f", "missing-equals"], stdin: "", limits: {} },
    { args: ["--json"], stdin: '{"__proto__":"hello"}', limits: { maxInputBytes: 3 } },
    { args: ["--json"], stdin: '{"__proto__":"hello"}', limits: { maxHttpBytes: 3 } },
    { args: ["-f", "__proto__=hello"], stdin: "", limits: { maxHttpBytes: 3 } },
  ]) {
    const h = harness(() => json({}), { limits });
    const result = await h.run(["workflow", "run", "5", "--ref", "main", "-R", "owner/repo", ...args], undefined, stdin);
    assert.equal(result.exitCode, 1);
    assert.notEqual(result.stderr, "");
    assert.equal(h.requests.length, 0);
  }
});

test("HTTP workflow selection rejects missing, ambiguous and truncated names before mutation", async () => {
  for (const [workflows, options, headers, error] of [
    [[], {}, {}, "not find"],
    [[{ id: 1, name: "CI" }, { id: 2, name: "ci" }], {}, {}, "unique"],
    [[{ id: 1, name: "CI" }], { limits: { maxItems: 1 } }, { link: '<https://api.github.com/repos/owner/repo/actions/workflows?page=2>; rel="next"' }, "maxItems"],
  ] as const) {
    const h = harness(() => json({ workflows }, headers), options);
    const result = await h.run(["workflow", "enable", "CI", "-R", "owner/repo"]);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(error), result.stderr);
    assert.equal(result.stdout, "");
    assert.ok(h.requests.every(request => request.method === "GET"));
  }
});


test("HTTP workflow name lookup excludes disabled workflows from view and dispatch", async () => {
  for (const command of [["workflow", "run", "CI", "--ref", "main"], ["workflow", "view", "CI"], ["run", "list", "-w", "CI"]]) {
    const h = harness(() => json({ workflows: [{ id: 1, name: "CI", state: "disabled_manually" }] }));
    const result = await h.run([...command, "-R", "owner/repo"]);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("not find"), result.stderr);
    assert.equal(h.requests.length, 1);
  }
});

for (const sub of ["list", "delete", "add"]) {
  test(`HTTP ssh-key ${sub} rejects invalid key types before requesting`, async () => {
    const h = harness(() => json(sub === "list" ? [] : {}));
    const result = await h.run(["ssh-key", sub, ...(sub === "delete" ? ["8"] : sub === "add" ? ["-"] : []), "--type", "invalid"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "gh: key type must be authentication or signing\n");
    assert.equal(result.stdout, "");
    assert.equal(h.requests.length, 0);
  });
}

for (const sub of ["list", "delete"]) {
  for (const type of [undefined, "authentication", "signing"]) {
    test(`HTTP ssh-key ${sub} routes ${type ?? "default"} keys to the selected collection`, async () => {
      const h = harness(() => json(sub === "list" ? [] : {}));
      const result = await h.run(["ssh-key", sub, ...(sub === "delete" ? ["8"] : []), ...(type === undefined ? [] : ["--type", type])]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(h.requests.length, 1);
      assert.equal(h.requests[0]!.method, sub === "list" ? "GET" : "DELETE");
      assert.equal(new URL(h.requests[0]!.url).pathname, `/user/${type === "signing" ? "ssh_signing_keys" : "keys"}${sub === "delete" ? "/8" : ""}`);
    });
  }
}
