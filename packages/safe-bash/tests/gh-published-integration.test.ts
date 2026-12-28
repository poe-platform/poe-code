import { ghCommands, createGitHubBackend } from "safe-bash-command-gh";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

test("gh and git plugins work seamlessly inside @poe-platform/safe-bash Shell scripts and pipelines", async () => {
  const { Shell, standardCommands, gitCommands, ghCommands } = await import(
    "../src/index.js"
  );
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/workspace", { recursive: true });

  const script = [
    "set -e",
    "cd /workspace",
    "gh repo clone octocat/Hello-World",
    "cd Hello-World",
    "git checkout -b feat/shell-script-pr",
    "printf 'export const version = 2;\\n' > src/version.ts",
    "git add src/version.ts",
    "git commit -m 'feat: add version export'",
    "PR_URL=$(gh pr create --fill -l enhancement)",
    "PR_NUM=$(gh pr view --json number -q .number)",
    "gh pr review \"$PR_NUM\" --approve -b 'Ship it'",
    "gh pr merge \"$PR_NUM\" --squash --delete-branch",
    "printf 'MERGED:%s:%s\\n' \"$PR_NUM\" \"$(git rev-parse --abbrev-ref HEAD)\"",
  ].join("\n");

  await writeFuseFile(fs, "/workspace/workflow.sh", new TextEncoder().encode(script));

  const shell = new Shell({
    fs,
    cwd: "/workspace",
  })
    .use(standardCommands())
    .use(gitCommands())
    .use(ghCommands());

  const result = await shell.exec("sh /workspace/workflow.sh");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /MERGED:1:main/u);
  assert.equal(
    new TextDecoder().decode(await readFuseFile(fs, "/workspace/Hello-World/src/version.ts")),
    "export const version = 2;\n"
  );
});

test("issue URL edits and comment changes work through shell command substitutions", async () => {
  const { Shell, standardCommands } = await import("../src/index.js");
  const backend = createGitHubBackend({ defaultUser: "octocat" });
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(standardCommands()).use(ghCommands({ backend }));
  const result = await shell.exec([
    "set -e",
    "url=$(gh issue create -R alice/proj -t Issue -b Original)",
    "gh issue edit \"$url\" --add-assignee bob -m Release --add-project Board -F - > /dev/null <<'EOF'",
    "Updated body",
    "EOF",
    "comment=$(gh issue comment \"$url\" --edit-last --create-if-none -b First)",
    "edited=$(gh issue comment \"$url\" --edit-last -b Edited)",
    "gh issue view \"$url\" --json body,assignees,milestone,projectItems,comments",
    "deleted=$(gh issue comment \"$url\" --delete-last --yes)",
  ].join("\n"));
  assert.equal(result.exitCode, 0, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.equal(data.body, "Updated body\n");
  assert.deepEqual(data.assignees, [{ login: "bob" }]);
  assert.equal(data.milestone.title, "Release");
  assert.deepEqual(data.projectItems, [{ title: "Board" }]);
  assert.equal(data.comments.length, 1);
  assert.equal(data.comments[0].body, "Edited");
  assert.equal([...backend.getOrCreateRepo("alice", "proj").issues.values()][0]!.comments.length, 0);
});

test("shared plugin isolates shell state and gh does not drain while-read pipelines", async () => {
  const { Shell, standardCommands } = await import("../src/index.js");
  const plugin = ghCommands();
  const first = new Shell({ fs: createMemoryFuseFileSystem() }).use(standardCommands()).use(plugin);
  const second = new Shell({ fs: createMemoryFuseFileSystem() }).use(standardCommands()).use(plugin);
  assert.equal((await first.exec('gh auth login --with-token <<< "private-shell-token"')).exitCode, 0);
  assert.equal((await first.exec("gh auth token")).stdout.trim(), "private-shell-token");
  assert.notEqual((await second.exec("gh auth token")).stdout.trim(), "private-shell-token");
  assert.equal((await first.exec("gh issue create -R octocat/isolation -t private -b body")).exitCode, 0);
  assert.deepEqual(JSON.parse((await first.exec("gh issue list -R octocat/isolation --json title")).stdout), [{ title: "private" }]);
  assert.equal(JSON.parse((await second.exec("gh issue list -R octocat/isolation --json title")).stdout).length, 0);
  const result = await first.exec('printf "item1\\nitem2\\nitem3\\n" | while read -r x; do gh --version >/dev/null; echo "got:$x"; done');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "got:item1\ngot:item2\ngot:item3\n");
});

test("native GH state survives substitutions and shared shells without trusting copied roots or metadata", async () => {
  const { Shell, standardCommands } = await import("../src/index.js");
  const plugin = ghCommands(), core = createMemoryFuseFileSystem(), other = createMemoryFuseFileSystem();
  const attrs = await core.getattr(core.root);
  other.getattr = async () => attrs;
  const first = new Shell({ fs: core }).use(standardCommands()).use(plugin);
  const shared = new Shell({ fs: core }).use(standardCommands()).use(plugin);
  const copied = new Shell({ fs: { ...core } }).use(standardCommands()).use(plugin);
  const forged = new Shell({ fs: other }).use(standardCommands()).use(plugin);
  try {
    const created = await first.exec('value=$(gh issue create -R octocat/private -t hidden -b body); gh issue list -R octocat/private --json title');
    assert.equal(created.exitCode, 0, created.stderr);
    assert.deepEqual(JSON.parse(created.stdout), [{ title: "hidden" }]);
    const visible = await shared.exec('gh issue list -R octocat/private --json title | cat');
    assert.equal(visible.exitCode, 0, visible.stderr);
    assert.deepEqual(JSON.parse(visible.stdout), [{ title: "hidden" }]);
    for (const isolated of [copied, forged]) {
      const result = await isolated.exec('gh issue list -R octocat/private --json title');
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), []);
    }
  } finally {
    for (const shell of [first, shared, copied, forged]) await shell.dispose();
    await core.destroy(); await other.destroy();
  }
});

test("agent command composition includes gh with default and custom families", async () => {
  const { Shell, agentCommands } = await import("../src/index.js");
  for (const options of [{}, { gh: { limits: { maxOutputBytes: 1 } }, bytes: {} }]) {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands(options));
    const result = await shell.exec("gh version");
    if ("gh" in options) {
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /output byte limit/u);
    } else {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.match(result.stdout, /gh version/u);
    }
  }
});


test("bundled gh preserves API input bodies, typed placeholders, and empty arrays", async () => {
  const { Shell, ghCommands } = await import("../src/index.js");
  const fs = createMemoryFuseFileSystem();
  const encoder = new TextEncoder();
  const requests: import("safe-bash-command-gh").GhHttpRequest[] = [];
  const shell = new Shell({ fs }).use(ghCommands({ http: async request => {
    requests.push(request);
    return { status: 200, headers: {}, body: encoder.encode('{"ok":true}') };
  } }));
  const body = ' {"title":"unchanged"}\n';
  await writeFuseFile(fs, "/payload.json", encoder.encode(body));
  try {
    const fields = await shell.exec("gh api items -R acme/project -F 'name={owner}/{repo}' -F 'labels[]'");
    assert.equal(fields.exitCode, 0, fields.stderr);
    assert.equal(fields.stdout, '{"ok":true}');
    assert.equal(requests.length, 1);
    assert.equal(requests[0]!.method, "POST");
    assert.deepEqual(JSON.parse(new TextDecoder().decode(requests[0]!.body)), { name: "acme/project", labels: [] });
    const input = await shell.exec("gh api 'items?existing=keep' --input /payload.json -F count=2");
    assert.equal(input.exitCode, 0, input.stderr);
    assert.equal(input.stdout, '{"ok":true}');
    assert.equal(requests.length, 2);
    assert.equal(requests[1]!.method, "POST");
    assert.deepEqual([...new URL(requests[1]!.url).searchParams], [["existing", "keep"], ["count", "2"]]);
    assert.deepEqual(requests[1]!.body, encoder.encode(body));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled gh resolves workflow names and reruns jobs with debug logging", async () => {
  const { Shell, ghCommands } = await import("../src/index.js");
  const fs = createMemoryFuseFileSystem();
  const encoder = new TextEncoder();
  const requests: import("safe-bash-command-gh").GhHttpRequest[] = [];
  const shell = new Shell({ fs }).use(ghCommands({ http: async request => {
    requests.push(request);
    const data = new URL(request.url).pathname.endsWith("/workflows")
      ? { workflows: [{ id: 88, name: "Build Checks", state: "active" }] } : {};
    return { status: 200, headers: {}, body: encoder.encode(JSON.stringify(data)) };
  } }));
  try {
    const result = await shell.exec('gh workflow run "Build Checks" -R acme/project --ref main && gh run rerun -R acme/project -j 73 -d');
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(requests.map(request => [request.method, new URL(request.url).pathname]), [
      ["GET", "/repos/acme/project/actions/workflows"],
      ["POST", "/repos/acme/project/actions/workflows/88/dispatches"],
      ["POST", "/repos/acme/project/actions/jobs/73/rerun"],
    ]);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(requests[1]!.body)), { ref: "main", inputs: {} });
    assert.deepEqual(JSON.parse(new TextDecoder().decode(requests[2]!.body)), { enable_debug_logging: true });
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled gh redirects API template pages without inserting newlines", async () => {
  const { Shell, ghCommands } = await import("../src/index.js");
  const fs = createMemoryFuseFileSystem();
  const pages = ["[1]", "[]", "[2]"];
  let requests = 0;
  const shell = new Shell({ fs }).use(ghCommands({ http: async () => {
    const body = pages[requests++];
    assert.notEqual(body, undefined);
    return { status: 200, body: new TextEncoder().encode(body), headers: requests < pages.length
      ? { link: `<https://api.github.com/probe?page=${requests + 1}>; rel="next"` } : {} };
  } }));
  try {
    const result = await shell.exec("gh api probe --paginate --template '{{range .}}{{.}}{{end}}' > /result");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/result")), "12");
    assert.equal(requests, 3);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled gh downloads HTTP attestations into the shell filesystem", async () => {
  const { Shell, ghCommands } = await import("../src/index.js");
  const fs = createMemoryFuseFileSystem();
  const encoder = new TextEncoder();
  const bundle = { dsseEnvelope: { payload: "recorded bundle" } };
  const digest = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
  const requests: import("safe-bash-command-gh").GhHttpRequest[] = [];
  const shell = new Shell({ fs }).use(ghCommands({ http: async request => {
    requests.push(request);
    return { status: 200, headers: {}, body: encoder.encode(JSON.stringify({ attestations: [{ bundle }] })) };
  } }));
  await writeFuseFile(fs, "/artifact", new Uint8Array());
  try {
    const result = await shell.exec("gh attestation download /artifact -R acme/project");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.includes(`sha256:${digest}.jsonl`));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/sha256:${digest}.jsonl`)), `${JSON.stringify(bundle)}\n`);
    assert.equal(new URL(requests[0]!.url).pathname, `/repos/acme/project/attestations/sha256:${digest}`);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
