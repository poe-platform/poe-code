import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { statFusePath } from "@poe-code/safe-fs/runtime-core";
import { createGhCommand, createGitHubBackend, evalSyncGh, type GhCommandOptions } from "./index.js";

function harness(options: GhCommandOptions = {}) {
  const backend = createGitHubBackend();
  const fs = createMemoryFuseFileSystem();
  const command = createGhCommand({ backend, ...options });
  return { backend, fs, command, async run(args: string[]) {
    let stdout = "";
    let stderr = "";
    const result = await command.execute({ command: "gh", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () { assert.fail("unsupported host operations must leave stdin unread"); yield new Uint8Array(); })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } };
}

test("shell aliases fail explicitly before dispatch in offline and HTTP modes", async () => {
  for (const http of [undefined, async () => { assert.fail("shell aliases must not send HTTP requests"); }]) {
    const h = harness({ http });
    for (const expansion of ["!gh version", "!gh version | cat", "!printf hello", "!gh issue create -R owner/repo -t title -b body"]) {
      assert.equal((await h.run(["alias", "set", "shell", expansion])).exitCode, 0);
      assert.equal(evalSyncGh(h.command.execute, ["shell"], {}), undefined);
      const result = await h.run(["shell"]);
      assert.equal(result.exitCode, 1, expansion);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "gh: shell aliases are not supported in this sandbox\n");
    }
    assert.equal(h.backend.repos.has("owner/repo"), false);
    assert.equal((await h.run(["alias", "set", "plain", "version"])).exitCode, 0);
    const neighbor = await h.run(["plain"]);
    assert.equal(neighbor.exitCode, 0, neighbor.stderr);
    assert.ok(neighbor.stdout.startsWith("gh version 2.67.0"));
  }
});

test("offline extension host operations cannot report simulated success", async () => {
  const h = harness();
  assert.equal((await h.run(["extension", "install", "owner/gh-demo"])).exitCode, 0);
  const extensions = [...h.backend.extensions.entries()];
  for (const operation of ["create", "exec", "browse", "upgrade"]) {
    const result = await h.run(["extension", operation, "demo"]);
    assert.equal(result.exitCode, 1, operation);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `gh: extension ${operation} is not supported in this sandbox\n`);
    assert.deepEqual([...h.backend.extensions.entries()], extensions);
  }
  await assert.rejects(statFusePath(h.fs, "/gh-demo"));
  assert.deepEqual(await h.run(["extension", "list"]), {
    exitCode: 0, stdout: "gh-demo\towner/gh-demo\tv1.0.0\n", stderr: "",
  });
});

test("offline codespace host operations fail while metadata operations still work", async () => {
  const h = harness();
  assert.equal((await h.run(["codespace", "create", "-r", "owner/repo"])).exitCode, 0);
  const codespaces = structuredClone([...h.backend.codespaces.entries()]);
  for (const operation of ["ssh", "code", "jupyter", "cp", "ports", "unknown"]) {
    const result = await h.run(["codespace", operation, "-c", "codespace-1"]);
    assert.equal(result.exitCode, 1, operation);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `gh: codespace ${operation} is not supported in this sandbox\n`);
    assert.deepEqual([...h.backend.codespaces.entries()], codespaces);
  }
  const neighbor = await h.run(["codespace", "view", "-c", "codespace-1"]);
  assert.equal(neighbor.exitCode, 0, neighbor.stderr);
  assert.ok(neighbor.stdout.includes("Repository: owner/repo\n"));
});

test("HTTP host capabilities remain unavailable without requests or offline side effects", async () => {
  const h = harness({ http: async () => { assert.fail("unsupported host operations must not send HTTP requests"); } });
  for (const args of [
    ["repo", "clone", "owner/repo"],
    ["pr", "checkout", "1", "-R", "owner/repo"],
    ["extension", "exec", "demo"],
    ["codespace", "ssh", "-c", "demo"],
    ["codespace", "code", "-c", "demo"],
    ["issue", "create", "-R", "owner/repo", "--editor"],
  ]) {
    const result = await h.run(args);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(args.includes("--editor") ? "unknown flag: --editor" : "not supported with injected HTTP"), result.stderr);
  }
  assert.equal(h.backend.repos.has("owner/repo"), false);
  assert.equal(h.backend.extensions.size, 0);
  assert.equal(h.backend.codespaces.size, 0);
  await assert.rejects(statFusePath(h.fs, "/repo"));
});
