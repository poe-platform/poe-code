import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { standardCommands } from "../../src/commands/index.js";
import { createObjectBackend, opCommands, createOpCommand, createOpCommands, type OpLimits } from "../../src/commands/op/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

import { opCommands as packageOpCommands } from "safe-bash-command-op";

test("op factories accept omitted options and expose limits", () => {
  const limits: OpLimits = { maxInputBytes: 2 };
  assert.equal(createOpCommand().name, "op");
  assert.equal(createOpCommands()[0].name, "op");
  assert.equal(opCommands().name, "op-commands");
  assert.equal(createOpCommand({ limits }).name, "op");
});

test("standalone op plugin bridges cwd-relative VFS input and private output", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/template", encode("TOKEN={{ op://Team/Login/password }}\n"));
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(packageOpCommands({ backend: backendFixture() }));
  const injected = await shell.exec("op inject -i template -o rendered");
  assert.equal(injected.exitCode, 0, injected.stderr);
  assert.deepEqual(await readFuseFile(fs, "/work/rendered"), encode("TOKEN=synthetic-token\n"));
  const read = await shell.exec("op read op://Team/Login/password -o secret");
  assert.equal(read.exitCode, 0, read.stderr);
  assert.deepEqual(await readFuseFile(fs, "/work/secret"), encode("synthetic-token"));
  assert.equal((await statFusePath(fs, "/work/secret", {followFinal:false})).mode! & 0o777, 0o600);
});

const encode = (value: string) => new TextEncoder().encode(value);

function backendFixture() {
  return createObjectBackend({
    defaultVault: "team",
    vaults: [{ id: "team", name: "Team" }],
    items: [{ id: "login", title: "Login", vault: { id: "team" }, category: "LOGIN", fields: [{ id: "password", type: "CONCEALED", value: "synthetic-token" }] }],
  });
}

for (const [source, stdout] of [
  ["cat template | op inject --out-file rendered", "/work/rendered\n"],
  ["cat template | op inject --out-file rendered && cat rendered", "/work/rendered\nTOKEN=synthetic-token\n"],
] as const) test(`independent op pipeline injects stdin into cwd-relative VFS output: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/template", encode("TOKEN={{ op://Team/Login/password }}\n"));
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands());
  assert.notEqual((await shell.exec("op --version")).exitCode, 0);
  shell.use(opCommands({ backend: backendFixture(), authorize: () => "allow" }));
  const result = await shell.exec(source);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, stdout);
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/work/rendered"), encode("TOKEN=synthetic-token\n"));
  assert.equal((await statFusePath(fs, "/work/rendered")).mode! & 0o777, 0o600);
});

test("independent op child dispatch masks both streams and preserves parent environment", async context => {
  const reference = "op://Team/Login/password";
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/child-only", encode("virtual-only\n"));
  const shell = new Shell({ fs: fs, env: { TOKEN: reference, KEEP: "parent" } }).use(standardCommands());
  context.after(() => shell.dispose());
  let children = 0;
  shell.register({ name: "inspect-child", async execute(context) {
    children++;
    assert.equal(context.env.TOKEN, "synthetic-token");
    assert.equal(context.env.KEEP, "parent");
    assert.deepEqual(context.args, ["literal space", "$(not-executed)"]);
    await context.stdout.write(encode("stdout=" + context.env.TOKEN));
    await context.stderr.write(encode("stderr=" + context.env.TOKEN));
    return { exitCode: 9 };
  } });
  shell.use(opCommands({ backend: backendFixture(), authorize: () => "allow" }));
  const child = await shell.exec("op run -- inspect-child 'literal space' '$(not-executed)'");
  assert.equal(children, 1);
  assert.equal(child.exitCode, 9);
  assert.equal(child.stdout, "stdout=<concealed by 1Password>");
  assert.equal(child.stderr, "stderr=<concealed by 1Password>");
  for (const interpreter of ["/bin/sh", "/usr/bin/sh"]) {
    const virtual = await shell.exec(`op run -- ${interpreter} -c 'cat /child-only; printf "%s" "$TOKEN" > /child-result; printf "%s" "$TOKEN" >&2; KEEP=child; exit 7'`);
    assert.equal(virtual.exitCode, 7, interpreter);
    assert.equal(virtual.stdout, "virtual-only\n", interpreter);
    assert.equal(virtual.stderr, "<concealed by 1Password>", interpreter);
    assert.deepEqual(await readFuseFile(fs, "/child-result"), encode("synthetic-token"));
  }
  const parent = await shell.exec('printf "%s|%s" "$TOKEN" "$KEEP"');
  assert.equal(parent.exitCode, 0, parent.stderr);
  assert.equal(parent.stdout, reference + "|parent");
  const virtual = await shell.exec("op run -- /bin/sh -c 'printf VFS_ONLY > /virtual-child; cat /virtual-child'");
  assert.equal(virtual.exitCode, 0, virtual.stderr);
  assert.equal(virtual.stdout, "VFS_ONLY");
  assert.deepEqual(await readFuseFile(fs, "/virtual-child"), encode("VFS_ONLY"));
  const hostRead = await shell.exec("op run -- /bin/sh -c 'cat /etc/passwd'");
  assert.notEqual(hostRead.exitCode, 0);
  assert.equal(hostRead.stdout, "");
  for (const executable of ["/usr/local/bin/sh", "/bin/curl", "/usr/bin/node"]) {
    const unavailable = await shell.exec(`op run -- ${executable} -c 'printf HOST_ESCAPE'`);
    assert.equal(unavailable.exitCode, 127, executable);
    assert.equal(unavailable.stdout, "", executable);
  }
  assert.equal(children, 1);
});

test("independent op denial precedes VFS acquisition and child invocation", async () => {
  const fs = createMemoryFuseFileSystem();
  let reads = 0;
  const core = fs;
  const open = core.open;
  core.open = async (...args) => { reads++; return open(...args); };
  const backend = backendFixture();
  const shell = new Shell({ fs: fs });
  let decisions = 0;
  let children = 0;
  shell.register({ name: "effect", async execute() { children++; return { exitCode: 0 }; } });
  shell.use(opCommands({ backend, authorize: () => { decisions++; return "deny"; } }));
  const before = backend.snapshot();
  for (const source of ["op document create /missing.bin", "op run -- effect", "op item delete Login"]) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("permission denied"), result.stderr);
  }
  assert.equal(decisions, 3);
  assert.equal(reads, 0);
  assert.equal(children, 0);
  assert.deepEqual(backend.snapshot(), before);
});

test("independent resolved approval rejects a stale target without invoking its child", async () => {
  const backend = backendFixture();
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), env: { TOKEN: "op://Team/Login/password" } });
  let children = 0;
  let resolutions = 0;
  let approvals = 0;
  shell.register({ name: "effect", async execute() { children++; return { exitCode: 0 }; } });
  shell.use(opCommands({
    backend,
    authorize: () => "ask",
    authorizeResolution: () => { resolutions++; return true; },
    async approveResolved(manifest, context) {
      approvals++;
      assert.ok(manifest.targets.some(target => target.id === "login"));
      assert.equal(JSON.stringify(manifest).includes("synthetic-token"), false);
      await backend.execute({ resource: "item", action: "edit", args: ["login", "password=rotated-token"], flags: {} }, { signal: context.signal });
      return true;
    },
  }));
  const result = await shell.exec("op run -- effect");
  assert.equal(resolutions, 1);
  assert.equal(approvals, 1);
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(children, 0);
  assert.equal(backend.snapshot().items?.[0]?.fields?.find(field => field.id === "password")?.value, "rotated-token");
});


test("default op factories register a usable help command without options", async () => {
  assert.equal(createOpCommand().name, "op");
  assert.deepEqual(createOpCommands().map(command => command.name), ["op"]);
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(opCommands());
  try {
    const result = await shell.exec("op --help");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.includes("Usage:"));
  } finally { await shell.dispose(); }
});
