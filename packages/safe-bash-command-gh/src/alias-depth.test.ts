import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand, createGitHubBackend, evalSyncGh } from "./index.js";

function harness(maxAliasDepth = Infinity) {
  const backend = createGitHubBackend();
  const command = createGhCommand({ backend, limits: { maxAliasDepth } });
  return { backend, command, async run(args: string[]) {
    let stdout = "";
    let stderr = "";
    const fs = createMemoryFuseFileSystem();
    try {
      const result = await command.execute({ command: "gh", args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () { yield new TextEncoder().encode("Body"); })(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      return { ...result, stdout, stderr };
    } finally { await fs.destroy(); }
  } };
}

for (const maxAliasDepth of [1, 2]) {
  test(`sync aliases honor the ${maxAliasDepth}-expansion boundary`, async () => {
    const h = harness(maxAliasDepth);
    for (let i = 0; i <= maxAliasDepth; i++) {
      h.backend.config.aliases[`a${i}`] = i === maxAliasDepth ? "version" : `a${i + 1}`;
    }
    const exact = await h.run(["a1"]);
    assert.equal(exact.exitCode, 0);
    assert.equal(evalSyncGh(h.command.execute, ["a1"], {}), exact.stdout);
    assert.equal(evalSyncGh(h.command.execute, ["a0"], {}), undefined);
    assert.deepEqual(await h.run(["a0"]), {
      exitCode: 1, stdout: "", stderr: "gh: alias expansion depth limit exceeded\n",
    });
  });
}

test("sync aliases keep Infinity unbounded beyond eight expansions", async () => {
  const h = harness();
  for (let i = 0; i < 20; i++) h.backend.config.aliases[`a${i}`] = i === 19 ? "version" : `a${i + 1}`;
  const result = await h.run(["a0"]);
  assert.equal(result.exitCode, 0);
  assert.equal(evalSyncGh(h.command.execute, ["a0"], {}), result.stdout);
});

test("sync alias cycles defer to the async loop diagnostic even at the depth boundary", async () => {
  for (const maxAliasDepth of [2, Infinity]) {
    const h = harness(maxAliasDepth);
    h.backend.config.aliases.a = "b";
    h.backend.config.aliases.b = "a";
    assert.equal(evalSyncGh(h.command.execute, ["a"], {}), undefined);
    assert.deepEqual(await h.run(["a"]), {
      exitCode: 1, stdout: "", stderr: "gh: alias expansion loop detected\n",
    });
  }
});

test("sync alias fallback leaves mutations to one budgeted async execution", async (t) => {
  for (const maxAliasDepth of [1, 2]) {
    const h = harness(maxAliasDepth);
    h.backend.config.aliases.a = "b";
    h.backend.config.aliases.b = "issue create -R octocat/aliases -t Title";
    const repo = h.backend.getOrCreateRepo("octocat", "aliases");
    const createIssue = t.mock.method(h.backend, "createIssue");
    const args = ["a", ...(maxAliasDepth === 1 ? ["-b", "Body"] : ["--body-file", "-"])];
    assert.equal(evalSyncGh(h.command.execute, args, {}), undefined);
    assert.equal(createIssue.mock.callCount(), 0);
    assert.equal(repo.issues.size, 0);
    const result = await h.run(args);
    assert.equal(result.exitCode, maxAliasDepth === 1 ? 1 : 0);
    const mutations = maxAliasDepth === 1 ? 0 : 1;
    assert.equal(createIssue.mock.callCount(), mutations);
    assert.equal(repo.issues.size, mutations);
    if (mutations) assert.equal([...repo.issues.values()][0]!.body, "Body");
  }
});
