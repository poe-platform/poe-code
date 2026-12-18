import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "safe-bash-contracts/filesystem";
import { createGhCommand, createGitHubBackend, type GhCommandOptions, type GhHttpRequest, type GhHttpResponse } from "./index.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
function json(data: unknown, status = 200, headers: Record<string, string> = {}): GhHttpResponse {
  return { status, headers, body: encoder.encode(JSON.stringify(data)) };
}
function harness(reply: (request: GhHttpRequest) => GhHttpResponse, options: GhCommandOptions = {}) {
  const requests: GhHttpRequest[] = [];
  const backend = createGitHubBackend();
  const sizes = [backend.repos, backend.gists, backend.sshKeys, backend.gpgKeys, backend.codespaces].map(map => map.size);
  const fs = createMemoryFuseFileSystem();
  const command = createGhCommand({ ...options, backend, http: async request => { requests.push(request); return reply(request); } });
  return { requests, backend, fs, async run(args: string[], stdin = "stdin body", signal = new AbortController().signal) {
    let stdout = "", stderr = "";
    const result = await command.execute({ command: "gh", args, cwd: "/", env: {}, fs, signal,
      stdin: (async function* () { yield encoder.encode(stdin); })(),
      stdout: { async write(bytes) { stdout += decoder.decode(bytes); } },
      stderr: { async write(bytes) { stderr += decoder.decode(bytes); } },
    });
    assert.deepEqual([backend.repos, backend.gists, backend.sshKeys, backend.gpgKeys, backend.codespaces].map(map => map.size), sizes);
    return { ...result, stdout, stderr };
  } };
}
const body = (request: GhHttpRequest) => JSON.parse(decoder.decode(request.body));
const path = (request: GhHttpRequest) => new URL(request.url).pathname;
const gist = { id: "abc", html_url: "https://gist.github.com/owner/abc", files: { "old.txt": { content: "old" } } };

test("gist create sends VFS and stdin files with native metadata", async () => {
  const h = harness(() => json(gist, 201));
  await writeFuseFile(h.fs, "/note.txt", encoder.encode("file body"));
  const result = await h.run(["gist", "create", "/note.txt", "-", "-f", "input.txt", "-d", "Notes", "-p"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, `${gist.html_url}\n`);
  assert.equal(path(h.requests[0]!), "/gists");
  assert.equal(h.requests[0]!.method, "POST");
  assert.deepEqual(body(h.requests[0]!), { description: "Notes", public: true, files: { "note.txt": { content: "file body" }, "input.txt": { content: "stdin body" } } });
});

for (const filename of ["missing.txt", "__proto__", "constructor", "toString"]) {
  test(`gist view reports absent ${filename} as a missing file`, async () => {
    const h = harness(() => json({ files: { "a.txt": { content: "Present" } } }));
    const result = await h.run(["gist", "view", "abc", "--filename", filename]);
    assert.equal(result.stdout, "");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, `gh: gist file ${filename} not found\n`);
    assert.deepEqual(h.requests.map(request => [request.method, path(request)]), [["GET", "/gists/abc"]]);
  });

  test(`gist view selects an own ${filename} file`, async () => {
    const h = harness(() => json({ files: { [filename]: { content: "Present" } } }));
    const result = await h.run(["gist", "view", "abc", "--filename", filename]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "Present\n");
    assert.equal(result.stderr, "");
    assert.deepEqual(h.requests.map(request => [request.method, path(request)]), [["GET", "/gists/abc"]]);
  });
}

test("gist edits and rename patch the actual gist ID and files", async () => {
  const h = harness(() => json(gist));
  await writeFuseFile(h.fs, "/new.txt", encoder.encode("new"));
  for (const args of [
    ["edit", gist.html_url, "-a", "/new.txt", "-f", "added.txt", "-r", "old.txt", "-d", "Updated"],
    ["edit", "abc", "-f", "old.txt", "-"],
    ["rename", gist.html_url, "old.txt", "renamed.txt"],
  ]) {
    const result = await h.run(["gist", ...args]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(h.requests.at(-1)!.method, "PATCH");
    assert.equal(path(h.requests.at(-1)!), "/gists/abc");
  }
  const mutations = h.requests.filter(request => request.method === "PATCH");
  assert.deepEqual(body(mutations[0]!), { description: "Updated", files: { "added.txt": { content: "new" }, "old.txt": null } });
  assert.deepEqual(body(mutations[1]!), { files: { "old.txt": { content: "stdin body" } } });
  assert.deepEqual(body(mutations[2]!), { files: { "old.txt": { filename: "renamed.txt" } } });
});

test("label clone paginates source and destination and updates collisions only with force", async () => {
  for (const force of [false, true]) {
    const h = harness(request => {
      if (request.method !== "GET") return json({});
      if (path(request) === "/repos/source/repo/labels") return new URL(request.url).searchParams.has("page")
        ? json([{ name: "new", color: "ffffff", description: "Added" }])
        : json([{ name: "BUG", color: "ff0000", description: null }], 200, { link: '<https://api.github.com/repos/source/repo/labels?page=2>; rel="next"' });
      return json([{ name: "bug", color: "000000" }]);
    });
    const result = await h.run(["label", "clone", "source/repo", "-R", "target/repo", ...(force ? ["--force"] : [])]);
    assert.equal(result.exitCode, 0, result.stderr);
    const mutations = h.requests.filter(request => request.method !== "GET");
    assert.equal(mutations.length, force ? 2 : 1);
    if (force) { assert.equal(mutations[0]!.method, "PATCH"); assert.equal(path(mutations[0]!), "/repos/target/repo/labels/bug"); }
    assert.deepEqual(body(mutations.at(-1)!), { name: "new", color: "ffffff", description: "Added" });
  }
});

test("SSH authentication/signing and GPG additions use provided public keys", async () => {
  for (const [command, extra, endpoint, expected] of [
    ["ssh-key", [], "/user/keys", { key: "public-key", title: "Laptop" }],
    ["ssh-key", ["--type", "signing"], "/user/ssh_signing_keys", { key: "public-key", title: "Laptop" }],
    ["gpg-key", [], "/user/gpg_keys", { armored_public_key: "public-key", name: "Laptop" }],
  ] as const) {
    const h = harness(() => json({ id: 42, key_id: "ABC" }, 201));
    await writeFuseFile(h.fs, "/key.pub", encoder.encode("public-key\n"));
    const result = await h.run([command, "add", "/key.pub", "-t", "Laptop", ...extra]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(path(h.requests[0]!), endpoint);
    assert.equal(h.requests[0]!.method, "POST");
    assert.deepEqual(body(h.requests[0]!), expected);
  }
  const h = harness(() => json({}));
  assert.equal((await h.run(["ssh-key", "add", "-"], "")).exitCode, 1);
  assert.equal(h.requests.length, 0);
});

test("status queries the real viewer and applies organization and exclusion filters", async () => {
  const h = harness(request => path(request) === "/user" ? json({ login: "actual-user" }) : json({ items: [{ number: 7, title: "Actual issue", repository_url: "https://api.github.com/repos/acme/tool" }] }));
  const result = await h.run(["status", "--org", "acme", "--exclude", "acme/skip,acme/other"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes("acme/tool#7  Actual issue"));
  const queries = h.requests.filter(request => path(request) === "/search/issues").map(request => new URL(request.url).searchParams.get("q"));
  assert.equal(queries.length, 3);
  for (const query of queries) { assert.ok(query!.includes("actual-user")); assert.ok(query!.includes("org:acme")); assert.ok(query!.includes("-repo:acme/skip")); assert.ok(query!.includes("-repo:acme/other")); }
});

test("ruleset check fetches rules for the actual default or named branch", async () => {
  const h = harness(request => path(request) === "/repos/owner/repo" ? json({ default_branch: "trunk" }) : json([{ type: "required_signatures", ruleset_id: 99, ruleset_source: "owner/repo" }]));
  const result = await h.run(["ruleset", "check", "--default", "-R", "owner/repo"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(path(h.requests.at(-1)!), "/repos/owner/repo/rules/branches/trunk");
  assert.ok(result.stdout.includes("required_signatures"));
  assert.ok(!result.stdout.includes("pull_request"));
  assert.equal((await h.run(["ruleset", "check", "feature/work", "-R", "owner/repo"])).exitCode, 0);
  assert.equal(path(h.requests.at(-1)!), "/repos/owner/repo/rules/branches/feature%2Fwork");
});

test("codespace create resolves numeric repository ID and forwards explicit options", async () => {
  const h = harness(request => request.method === "GET" ? json({ id: 123 }) : json({ name: "real-codespace" }, 201));
  const result = await h.run(["cs", "create", "-r", "owner/repo", "-b", "topic", "-m", "standard", "-d", "Working"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "real-codespace\n");
  assert.equal(path(h.requests[1]!), "/user/codespaces");
  assert.deepEqual(body(h.requests[1]!), { repository_id: 123, ref: "topic", machine: "standard", display_name: "Working" });
});

test("extension search uses live repository search with native JSON fields", async () => {
  const h = harness(() => json({ items: [{ full_name: "acme/gh-real", name: "gh-real", description: "Real extension", html_url: "https://github.com/acme/gh-real", stargazers_count: 12 }] }));
  const result = await h.run(["extension", "search", "real", "--json", "nameWithOwner,stargazersCount", "--limit", "2"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ nameWithOwner: "acme/gh-real", stargazersCount: 12 }]);
  assert.equal(path(h.requests[0]!), "/search/repositories");
  assert.ok(new URL(h.requests[0]!.url).searchParams.get("q")!.includes("topic:gh-extension"));
});

test("ext search matches extension requests, output and status", async () => {
  for (const items of [[], [{ full_name: "acme/gh-needle", description: "Needle", stargazers_count: 1 }]]) {
    const h = harness(() => json({ items }));
    const signal = new AbortController().signal;
    const args = ["search", "needle", "--limit", "1"];
    const full = await h.run(["extension", ...args], "", signal);
    const alias = await h.run(["ext", ...args], "", signal);
    assert.equal(full.exitCode, 0, full.stderr);
    assert.equal(full.stdout, items.length ? "acme/gh-needle\tNeedle\t1\n" : "");
    assert.deepEqual(alias, full);
    assert.equal(h.requests.length, 2);
    assert.deepEqual(h.requests[1], h.requests[0]);
    const request = h.requests[0]!;
    assert.equal(request.method, "GET");
    const url = new URL(request.url);
    assert.equal(url.pathname, "/search/repositories");
    assert.equal(url.searchParams.get("q"), "needle topic:gh-extension");
    assert.equal(url.searchParams.get("per_page"), "1");
  }
});

test("extension aliases reject unknown subcommands and native execution in HTTP mode", async () => {
  const h = harness(() => { throw new Error("unexpected HTTP request"); });
  for (const command of ["extension", "ext"]) {
    for (const args of [["unknown"], ["exec", "needle"]]) {
      const result = await h.run([command, ...args]);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("not supported with injected HTTP"), result.stderr);
    }
  }
  assert.equal(h.requests.length, 0);
});

test("browse no-browser returns truthful repository, issue, branch and file URLs", async () => {
  const h = harness(request => path(request).includes("/issues/") ? json({ html_url: "https://github.com/owner/repo/pull/7" }) : json({ html_url: "https://github.com/owner/repo", default_branch: "trunk" }), { openBrowser: async () => { throw new Error("must not open browser"); } });
  for (const [args, expected] of [
    [[], "https://github.com/owner/repo"], [["7"], "https://github.com/owner/repo/pull/7"],
    [["folder/a b.md"], "https://github.com/owner/repo/tree/trunk/folder/a%20b.md"],
    [["folder"], "https://github.com/owner/repo/tree/trunk/folder"],
    [["--branch", "feature/work"], "https://github.com/owner/repo/tree/feature%2Fwork"],
  ] as const) {
    const result = await h.run(["browse", "--no-browser", "-R", "owner/repo", ...args]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `${expected}\n`);
  }
});

test("HTTP browse opens the resolved destination through the configured browser callback", async () => {
  const opened: string[] = [];
  const h = harness(() => json({ html_url: "https://github.com/owner/repo" }), {
    openBrowser: async url => { opened.push(url); },
  });
  assert.deepEqual(await h.run(["browse", "--settings", "-R", "owner/repo"]), {
    exitCode: 0, stdout: "https://github.com/owner/repo/settings\n", stderr: "",
  });
  assert.deepEqual(opened, ["https://github.com/owner/repo/settings"]);
  assert.deepEqual(h.requests.map(request => [request.method, path(request)]), [["GET", "/repos/owner/repo"]]);
});

test("HTTP browse requires a browser capability unless --no-browser is selected", async () => {
  const h = harness(() => json({ html_url: "https://github.com/owner/repo" }));
  assert.deepEqual(await h.run(["browse", "-R", "owner/repo"]), {
    exitCode: 1, stdout: "", stderr: "gh: browser opening requires an explicit openBrowser callback\n",
  });
  assert.equal(h.requests.length, 0);
  assert.deepEqual(await h.run(["browse", "-n", "-R", "owner/repo"]), {
    exitCode: 0, stdout: "https://github.com/owner/repo\n", stderr: "",
  });
});

test("HTTP browse validates URLs and propagates browser errors without successful output", async () => {
  const opened: string[] = [];
  const h = harness(() => json({ html_url: "http://github.com/owner/repo" }), {
    openBrowser: async url => { opened.push(url); },
  });
  assert.deepEqual(await h.run(["browse", "-R", "owner/repo"]), {
    exitCode: 1, stdout: "", stderr: "gh: invalid GitHub browser URL\n",
  });
  assert.deepEqual(opened, []);
  const failing = harness(() => json({ html_url: "https://github.com/owner/repo" }), {
    openBrowser: async () => { throw new Error("browser failed"); },
  });
  assert.deepEqual(await failing.run(["browse", "-R", "owner/repo"]), {
    exitCode: 1, stdout: "", stderr: "gh: browser failed\n",
  });
});

test("secret scopes preserve user, organization app and environment endpoints", async () => {
  for (const [args, endpoint] of [
    [["--user"], "/user/codespaces/secrets"], [["--org", "acme", "--app", "dependabot"], "/orgs/acme/dependabot/secrets"],
    [["-R", "owner/repo", "--env", "prod/eu"], "/repos/owner/repo/environments/prod%2Feu/secrets"],
  ]) {
    const h = harness(() => json({ secrets: [{ name: "TOKEN", updated_at: "today", visibility: "private" }] }));
    const result = await h.run(["secret", "list", ...args!, "--json", "name,updatedAt,visibility"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ name: "TOKEN", updatedAt: "today", visibility: "private" }]);
    assert.equal(path(h.requests[0]!), endpoint);
    assert.equal((await h.run(["secret", "remove", "TOKEN", ...args!])).exitCode, 0);
    assert.equal(path(h.requests.at(-1)!), `${endpoint}/TOKEN`);
    assert.equal(h.requests.at(-1)!.method, "DELETE");
  }
});

test("variable set updates existing values and only creates on genuine 404", async () => {
  for (const exists of [true, false]) {
    const h = harness(request => request.method === "GET" ? json(exists ? { name: "MODE", value: "old" } : { message: "Not Found" }, exists ? 200 : 404) : json({}));
    const result = await h.run(["variable", "set", "MODE", "--body", "new", "--env", "prod", "-R", "owner/repo"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(h.requests[1]!.method, exists ? "PATCH" : "POST");
    assert.equal(path(h.requests[1]!), `/repos/owner/repo/environments/prod/variables${exists ? "/MODE" : ""}`);
    assert.deepEqual(body(h.requests[1]!), { name: "MODE", value: "new" });
  }
  const h = harness(() => json({ message: "Forbidden" }, 403));
  assert.equal((await h.run(["variable", "set", "MODE", "--body", "new", "-R", "owner/repo"])).exitCode, 1);
  assert.equal(h.requests.length, 1);
});

test("miscellaneous requests respect errors, cancellation, bounds and unsupported flags", async () => {
  const failed = harness(() => json({ message: "Denied" }, 403));
  const result = await failed.run(["gist", "create", "-"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("HTTP 403"));
  const limited = harness(() => json({ id: 123 }), { limits: { maxHttpRequests: 1 } });
  assert.equal((await limited.run(["cs", "create", "-R", "owner/repo"])).exitCode, 1);
  assert.equal(limited.requests.length, 1);
  const invalid = harness(() => json({}));
  for (const args of [["gist", "create", "--unknown"], ["secret", "list", "--user", "--org", "acme"], ["variable", "get", "X", "--user"], ["ssh-key", "add", "-", "--type", "bad"]]) assert.equal((await invalid.run(args)).exitCode, 1);
  assert.equal(invalid.requests.length, 0);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(invalid.run(["gist", "create", "-"], "body", controller.signal), { name: "AbortError" });
  assert.equal(invalid.requests.length, 0);
});

test("label clone refuses incomplete bounded input before any mutation", async () => {
  const h = harness(() => json([{ name: "one", color: "ffffff" }], 200, { link: '<https://api.github.com/repos/source/repo/labels?page=2>; rel="next"' }), { limits: { maxItems: 1 } });
  const result = await h.run(["label", "clone", "source/repo", "-R", "owner/repo"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("item limit"));
  assert.ok(h.requests.every(request => request.method === "GET"));
});

test("secret listing follows pagination and refuses repeated pages", async () => {
  const h = harness(request => new URL(request.url).searchParams.has("page")
    ? json({ secrets: [{ name: "SECOND", updated_at: "later" }] })
    : json({ secrets: [{ name: "FIRST", updated_at: "today" }] }, 200, { link: '</user/codespaces/secrets?page=2>; rel="next"' }));
  const result = await h.run(["secret", "list", "--user", "--json", "name", "--jq", ".[].name"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "FIRST\nSECOND\n");
  assert.equal(h.requests.length, 2);
  const repeated = harness(() => json({ variables: [] }, 200, { link: '</orgs/acme/actions/variables?page=2>; rel="next"' }));
  assert.equal((await repeated.run(["variable", "list", "--org", "acme"])).exitCode, 1);
  assert.equal(repeated.requests.length, 2);
});

test("organization variable repository selection resolves numeric IDs", async () => {
  const h = harness(request => path(request).startsWith("/repos/") ? json({ id: path(request).endsWith("/one") ? 11 : 22 }) : json({ name: "MODE", value: "old" }));
  const result = await h.run(["variable", "set", "MODE", "--org", "acme", "--repos", "one,acme/two", "--body", ""]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(path(h.requests.at(-1)!), "/orgs/acme/actions/variables/MODE");
  assert.deepEqual(body(h.requests.at(-1)!), { name: "MODE", value: "", visibility: "selected", selected_repository_ids: [11, 22] });
});

test("misc handlers enforce aggregate file, input, output and HTTP byte budgets", async () => {
  for (const limits of [{ maxInputBytes: 3 }, { maxHttpBytes: 3 }]) {
    const h = harness(() => json(gist), { limits });
    await writeFuseFile(h.fs, "/note", encoder.encode("too long"));
    assert.equal((await h.run(["gist", "create", "/note"])).exitCode, 1);
    assert.equal(h.requests.length, 0);
  }
  const h = harness(() => json({ secrets: [{ name: "LONG_NAME", updated_at: "today" }] }), { limits: { maxOutputBytes: 3 } });
  assert.equal((await h.run(["secret", "list", "--user"])).exitCode, 1);
  const controller = new AbortController();
  const canceled = harness(() => { controller.abort(); return json({ id: 123 }); });
  await assert.rejects(canceled.run(["cs", "create", "-R", "owner/repo"], "", controller.signal), { name: "AbortError" });
  assert.equal(canceled.requests.length, 1);
});

test("variable reads preserve JSON projection, stdin and missing-name errors", async () => {
  const h = harness(() => json({ name: "MODE", value: "actual", created_at: "before", updated_at: "today" }));
  const result = await h.run(["variable", "get", "MODE", "-R", "owner/repo", "--json", "name,value,updatedAt"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { name: "MODE", value: "actual", updatedAt: "today" });
  const updated = await h.run(["variable", "set", "MODE", "-R", "owner/repo"], "stdin value\n");
  assert.equal(updated.exitCode, 0, updated.stderr);
  assert.equal(body(h.requests.at(-1)!).value, "stdin value\n");
  assert.equal((await h.run(["variable", "delete", "-R", "owner/repo"])).exitCode, 1);
});

test("extension search preserves repeated native qualifiers and JSON shapes", async () => {
  const h = harness(() => json({ items: [{ node_id: "R_1", full_name: "acme/gh-tool", owner: { node_id: "U_1", login: "acme", type: "Organization", html_url: "https://github.com/acme" }, license: null, disabled: false }] }));
  const result = await h.run(["extension", "search", "--owner", "acme", "--owner", "tools", "--license", "mit,apache-2.0", "--json", "fullName,owner,license,isDisabled"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const query = new URL(h.requests[0]!.url).searchParams.get("q")!;
  for (const term of ["user:acme", "user:tools", "license:mit", "license:apache-2.0"]) assert.ok(query.includes(term), query);
  assert.deepEqual(JSON.parse(result.stdout), [{ fullName: "acme/gh-tool", owner: { id: "U_1", login: "acme", type: "Organization", url: "https://github.com/acme", is_bot: false }, license: { key: "", name: "", url: "" }, isDisabled: false }]);
});

test("selected repository metadata uses the live count endpoint only when requested", async () => {
  const selected = "https://api.github.com/orgs/acme/actions/secrets/TOKEN/repositories";
  const h = harness(request => path(request).endsWith("/repositories") ? json({ total_count: 42, repositories: [] }) : json({ secrets: [{ name: "TOKEN", updated_at: "today", visibility: "selected", selected_repositories_url: selected }] }));
  const result = await h.run(["secret", "list", "--org", "acme", "--json", "name,selectedReposURL,numSelectedRepos"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ name: "TOKEN", selectedReposURL: selected, numSelectedRepos: 42 }]);
  assert.equal(h.requests.length, 2);
});

test("ambiguous inputs fail before mutation instead of silently discarding flags", async () => {
  const h = harness(() => json({}));
  for (const args of [
    ["gist", "create", "/file", "--filename", "ignored"],
    ["gist", "edit", "abc", "--desc", "new", "--filename", "ignored"],
    ["browse", "--no-browser", "--settings", "--releases", "-R", "owner/repo"],
    ["variable", "set", "MODE", "positional", "--body", "ignored", "-R", "owner/repo"],
  ]) { const result = await h.run(args); assert.equal(result.exitCode, 1, JSON.stringify(args)); }
  assert.equal(h.requests.length, 0);
});
