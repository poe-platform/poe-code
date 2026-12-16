import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createGhCommand, createGitHubBackend, evalSyncGh, type GhHttpTransport } from "./index.js";

function harness(http: GhHttpTransport) {
  const fs = createMemoryFuseFileSystem();
  const backend = createGitHubBackend({ defaultToken: "offline-only-token" });
  const command = createGhCommand({ backend, http });
  const run = async (args: readonly string[], env: Record<string, string> = {}) => {
    let stdout = "";
    let stderr = "";
    let reads = 0;
    const result = await command.execute({
      command: "gh", args, fs, cwd: "/work", env: { HOME: "/home/user", ...env },
      signal: new AbortController().signal,
      stdin: (async function* () { reads++; yield new TextEncoder().encode("agent-supplied-token"); })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr, reads };
  };
  return { fs, backend, command, run };
}

test("injected HTTP denies credential retrieval and mutation, including aliases, without reading or writing credentials", async () => {
  const { fs, backend, run } = harness(async () => { throw new Error("auth must not call HTTP"); });
  await mkdirFusePath(fs, "/work/.git", { recursive: true });
  await writeFuseFile(fs, "/work/.git/config", new TextEncoder().encode("[core]\n"));
  const before = structuredClone(backend.config);
  const commands = [
    ["token"], ["token", "--hostname", "github.com", "--user", "octocat"],
    ["status", "--show-token"], ["status", "-t", "--json", "hosts"],
    ["login", "--with-token"], ["logout"], ["refresh"], ["switch"],
    ["setup-git"], ["git-credential", "get"],
  ];
  for (const args of commands) {
    for (const alias of ["", "plain", "shell"]) {
      backend.config.aliases.credentials = `${alias === "shell" ? "!gh " : ""}auth ${args.join(" ")}`;
      const result = await run(alias ? ["credentials"] : ["auth", ...args], { GH_TOKEN: "env-only-token" });
      assert.equal(result.exitCode, 1, args.join(" "));
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(alias === "shell" ? "shell aliases are not supported" : "externally"), result.stderr);
      assert.equal(result.reads, 0);
      for (const token of ["offline-only-token", "env-only-token", "gho_default"]) {
        assert.ok(!result.stderr.includes(token));
      }
    }
  }
  delete backend.config.aliases.credentials;
  assert.deepEqual(backend.config, before);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/.git/config")), "[core]\n");
  await assert.rejects(readFuseFile(fs, "/home/user/.config/gh/hosts.yml"));
  const config = await run(["config", "get", "oauth_token", "--host", "github.com"]);
  assert.equal(config.exitCode, 1);
  assert.equal(config.stdout, "");
});

test("external auth status reports transport ownership without claiming an account or advertising login/token commands", async () => {
  const { run } = harness(async () => { throw new Error("status must not call HTTP"); });
  const status = await run(["auth", "status"]);
  assert.equal(status.exitCode, 0, status.stderr);
  assert.ok(status.stdout.includes("externally"));
  assert.ok(!status.stdout.includes("octocat"));
  const json = await run(["auth", "status", "--json", "hosts", "--jq", ".hosts[\"github.com\"][0].state"]);
  assert.equal(json.exitCode, 0, json.stderr);
  assert.equal(json.stdout, "external\n");
  for (const args of [["auth"], ["auth", "--help"], ["auth", "help"]]) {
    const help = await run(args);
    assert.equal(help.exitCode, 0);
    assert.ok(help.stdout.includes("externally"));
    assert.ok(!help.stdout.includes("login"));
    assert.ok(!help.stdout.includes("token:"));
  }
});

test("HTTP mode never sends offline or environment authentication to the transport", async () => {
  const seen: string[] = [];
  const { run } = harness(async request => {
    seen.push(request.url);
    assert.equal(request.headers.authorization, undefined);
    assert.equal(request.headers.accept, "application/vnd.github+json");
    return { status: 200, headers: {}, body: new TextEncoder().encode('{"login":"remote-user"}') };
  });
  const result = await run(["api", "user", "--jq", ".login"], {
    GH_TOKEN: "env-only-token", GITHUB_TOKEN: "other-env-token", GH_ENTERPRISE_TOKEN: "enterprise-token", GH_DEBUG: "api",
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "remote-user\n");
  assert.deepEqual(seen, ["https://api.github.com/user"]);
});

test("external authentication rejects header and URL credential overrides before calling HTTP", async () => {
  let calls = 0;
  const { run } = harness(async () => { calls++; return { status: 200, headers: {}, body: new Uint8Array() }; });
  for (const header of ["Authorization", "aUtHoRiZaTiOn", "Proxy-Authorization", "Cookie", "Host", " authorization "]) {
    const result = await run(["api", "user", "-H", `${header}: agent-supplied-token`]);
    assert.equal(result.exitCode, 1, header);
    assert.ok(!result.stderr.includes("agent-supplied-token"));
  }
  const result = await run(["api", "https://user:agent-supplied-token@api.github.com/user"]);
  assert.equal(result.exitCode, 1);
  assert.ok(!result.stderr.includes("agent-supplied-token"));
  assert.equal(calls, 0);
});

test("synchronous evaluation cannot bypass external auth, including aliases and JSON status", () => {
  const { backend, command } = harness(async () => { throw new Error("not called"); });
  backend.config.aliases.credentials = "auth token";
  for (const args of [["auth", "token"], ["auth", "status", "--show-token"], ["auth", "status", "--json", "hosts"], ["credentials"]]) {
    assert.equal(evalSyncGh(command.execute, args, { GH_TOKEN: "env-only-token" }), undefined);
  }
});

test("transport exceptions cannot echo credentials into command output or debug output", async () => {
  const { run } = harness(async () => { throw new Error("request failed: Bearer sentinel-external-secret"); });
  const result = await run(["api", "user", "--include"], { GH_DEBUG: "api" });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "gh: external HTTP transport failed\n");
});

test("a trusted transport keeps its secret private when upstream echoes it in bodies and headers", async () => {
  // The real transport must perform this sanitization before crossing back into gh.
  const secret = "sentinel-external-secret";
  let status = 200;
  const { run, backend } = harness(async request => {
    assert.equal(request.headers.authorization, undefined);
    const upstream = { status, headers: { "x-echo": secret }, body: JSON.stringify({ message: secret }) };
    return {
      status: upstream.status,
      headers: { "x-echo": upstream.headers["x-echo"].split(secret).join("[redacted]") },
      body: new TextEncoder().encode(upstream.body.split(secret).join("[redacted]")),
    };
  });
  for (status of [200, 401]) {
    for (const flags of [["--include"], ["--jq", ".message"], ["--template", "{{.message}}"]]) {
      const result = await run(["api", "user", ...flags], { GH_DEBUG: "api" });
      assert.equal(result.exitCode, status === 200 ? 0 : 1);
      assert.ok((result.stdout + result.stderr).includes("[redacted]"));
      assert.ok(!(result.stdout + result.stderr).includes(secret));
    }
  }
  assert.ok(!JSON.stringify(backend.config).includes(secret));
});
