import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand, createGitHubBackend, evalSyncGh, type GhCommandOptions } from "./index.js";

function harness(options: GhCommandOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  const backend = createGitHubBackend();
  const command = createGhCommand({ backend, ...options });
  return { backend, command, async run(args: string[]) {
    let stdout = "", stderr = "";
    const result = await command.execute({ command: "gh", args, fs, cwd: "/", env: {},
      signal: new AbortController().signal,
      stdin: (async function* () { yield assert.fail("help and completion must not read stdin"); })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } };
}

test("completion generates native callbacks for each supported shell", async () => {
  const { run, command } = harness();
  for (const [shell, marker] of [["bash", "complete -F"], ["zsh", "compdef"], ["fish", "complete -c gh"], ["powershell", "Register-ArgumentCompleter"]]) {
    const args = ["completion", `--shell=${shell}`];
    const result = await run(args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.includes(marker!), `${shell}: ${result.stdout}`);
    assert.ok(result.stdout.includes("__completeNoDesc"));
    assert.equal(evalSyncGh(command.execute, args, {}), result.stdout);
  }
  assert.equal((await run(["completion"])).stdout, (await run(["completion", "-s", "bash"])).stdout);
});

test("completion validates shell flags and preserves output budgets", async () => {
  const { run, command } = harness();
  for (const args of [["-s", "invalid"], ["--shell"], ["--unknown"], ["fish"]]) {
    const result = await run(["completion", ...args]);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.length > 0);
    assert.equal(evalSyncGh(command.execute, ["completion", ...args], {}), undefined);
  }
  const bounded = harness({ limits: { maxOutputBytes: 8 } });
  const result = await bounded.run(["completion", "-s", "fish"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("output byte limit"));
  assert.equal(evalSyncGh(bounded.command.execute, ["completion", "-s", "fish"], {}), undefined);
});

test("completion resolves subcommands, flags, aliases, and values without effects", async () => {
  // Compact outputs recorded from GitHub CLI v2.67.0's __completeNoDesc endpoint.
  const { run, backend } = harness({ http: async () => { assert.fail("completion must not call HTTP"); } });
  backend.config.aliases.pulls = "pr list";
  const before = structuredClone(backend.config);
  for (const [args, expected] of [
    [["pr", "l"], "list\nlock\n:4\n"],
    [["pr", "list", "--sta"], "--state\n:4\n"],
    [["completion", "--shell", ""], "bash\nzsh\nfish\npowershell\n:4\n"],
    [["pulls", "--sta"], "--state\n:4\n"],
    [["pr", "ls", "--sta"], "--state\n:4\n"],
    [["completion", "--shell=f"], "--shell=fish\n:4\n"],
    [["pr", "list", "--state", "o"], "open\n:4\n"],
    [["-R", "acme/project", "pr", "l"], "list\nlock\n:4\n"],
    [["pr", "list", "--limit", ""], ":4\n"],
    [["pr", "list", "--", "--sta"], ":4\n"],
  ] as const) {
    const result = await run(["__completeNoDesc", ...args]);
    assert.deepEqual(result, { exitCode: 0, stdout: expected, stderr: "" }, args.join(" "));
  }
  assert.deepEqual(backend.config, before);
  const auth = await run(["__completeNoDesc", "auth", ""]);
  assert.equal(auth.stdout, "status\n:4\n");
});

test("help addresses commands and nested commands without executing them", async () => {
  for (const options of [{}, { http: async () => { assert.fail("help must not call HTTP"); } }]) {
    const { run, backend, command } = harness(options);
    const before = structuredClone(backend.config);
    for (const path of [["pr"], ["pr", "list"], ["issue", "create"], ["repo", "delete"], ["auth", "login"], ["completion"]]) {
      const result = await run(["help", ...path]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.ok(result.stdout.includes(`gh ${path.join(" ")}`), result.stdout);
      assert.equal((await run([...path, "--help"])).stdout, result.stdout);
      if (!options.http) assert.equal(evalSyncGh(command.execute, ["help", ...path], {}), result.stdout);
    }
    const list = await run(["help", "pr", "list"]);
    assert.ok(list.stdout.includes("--state"));
    assert.deepEqual(backend.config, before);
    assert.equal((await run(["help"])).stdout, (await run(["--help"])).stdout);
    assert.ok((await run(["version"])).stdout.startsWith("gh version 2.67.0"));
    const unknown = await run(["help", "not-a-command"]);
    assert.ok(unknown.stderr.includes("Unknown help topic"));
    assert.equal(unknown.stdout, "");
  }
});


test("completion loops are bounded and help output obeys the invocation budget", async () => {
  const { run, backend } = harness({ limits: { maxAliasDepth: 1 } });
  backend.config.aliases.loop = "loop";
  assert.deepEqual(await run(["__completeNoDesc", "loop", ""]), { exitCode: 0, stdout: ":4\n", stderr: "" });
  const description = await run(["__complete", "pr", "list", "--sta"]);
  assert.ok(description.stdout.startsWith("--state\tFilter by state:"));
  const bounded = harness({ limits: { maxOutputBytes: 8 } });
  const result = await bounded.run(["help", "pr", "list"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("output byte limit"));
  assert.equal(evalSyncGh(bounded.command.execute, ["help", "pr", "list"], {}), undefined);
});
