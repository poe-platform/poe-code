import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../../shell/index.js";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/core";
import { standardCommands } from "../index.js";
import { createObjectBackend, opCommands } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const seed = () => createObjectBackend({ vaults: [{ id: "vault", name: "Team" }], items: [{ id: "item", title: "Login", vault: { id: "vault" }, fields: [{ id: "password", type: "CONCEALED", value: "secret" }] }] });

test("read and inject confirm normalized virtual destinations after publishing exact bytes and modes", async () => {
  for (const command of ["read op://Team/Login/password", "inject --in-file template"]) {
    for (const destination of ["result", "nested/../nested/result", "/work/nested/result"]) {
      for (const overwrite of [false, true]) {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/work/nested", { recursive: true });
        await writeFuseFile(fs, "/work/template", encode("{{ op://Team/Login/password }}"));
        const expected = destination === "result" ? "/work/result" : "/work/nested/result";
        if (overwrite) await writeFuseFile(fs, expected, encode("old content"));
        const shell = new Shell({ fs, cwd: "/work" });
        shell.use(opCommands({ backend: seed(), authorize: () => "ask", authorizeResolution: () => true, approveResolved: () => true }));
        const result = await shell.exec(`op ${command} --out-file ${destination}${overwrite ? " --force --file-mode 0640" : ""}`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, expected + "\n");
        assert.deepEqual(await readFuseFile(fs, expected), encode("secret"));
        const mode = (await statFusePath(fs, expected)).mode;
        assert.ok(mode !== undefined);
        assert.equal(mode & 0o777, overwrite ? 0o640 : 0o600);
        const failed = await shell.exec(`op ${command} --out-file ${destination}`);
        assert.equal(failed.exitCode, 1);
        assert.equal(failed.stdout, "");
      }
    }
  }
});

test("op is explicit, shares pipelines, and preserves environment expansion", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { REF: "op://Team/Login/password" } });
  shell.use(standardCommands());
  assert.notEqual((await shell.exec('op read "$REF"')).exitCode, 0);
  shell.use(opCommands({ backend: seed(), authorize: () => "allow" }));
  const result = await shell.exec('op read "$REF" | cat');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "secret\n");
});

test("document input and secret output use cwd-relative virtual files and owned bytes", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const bytes = Uint8Array.of(0, 255, 128, 10);
  await writeFuseFile(fs, "/work/input.bin", bytes);
  const shell = new Shell({ fs, cwd: "/work" });
  shell.use(opCommands({ backend: createObjectBackend({ vaults: [{ id: "team", name: "Team" }, { id: "private", name: "Private" }], defaultVault: "team" }), authorize: () => "ask", authorizeResolution: () => true, approveResolved: () => true }));
  const created = await shell.exec("op document create input.bin --title Blob --format json");
  assert.equal(created.exitCode, 0, created.stderr);
  const id = (JSON.parse(created.stdout) as { id: string }).id;
  assert.equal(JSON.parse(created.stdout).vault.id, "team");
  const output = await shell.exec(`op document get ${id} --out-file result.bin`);
  assert.equal(output.exitCode, 0, output.stderr);
  assert.deepEqual(await readFuseFile(fs, "/work/result.bin"), bytes);
  const mode = (await statFusePath(fs, "/work/result.bin")).mode;
  assert.ok(mode !== undefined);
  assert.equal(mode & 0o777, 0o600);
  assert.notEqual((await shell.exec(`op document get ${id} --out-file result.bin`)).exitCode, 0);
  assert.equal((await shell.exec(`op document get ${id} --out-file result.bin --force`)).exitCode, 0);
});

test("denied input never reads VFS or stdin and resolved approval binds IDs", async () => {
  const fs = createMemoryFuseFileSystem();
  fs.read = async () => { assert.fail("denied command read VFS"); };
  const denied = new Shell({ fs });
  denied.use(opCommands({ backend: seed(), authorize: () => "deny" }));
  assert.equal((await denied.exec("op document create denied.bin")).exitCode, 1);
  let pulls = 0;
  const input = { async *[Symbol.asyncIterator]() { pulls++; yield encode("private input"); } };
  assert.equal((await denied.exec("op document create - --vault Team", { stdin: input })).exitCode, 1);
  assert.equal(pulls, 0);
  const stages: string[] = [];
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  shell.use(opCommands({ backend: seed(), authorize: () => "ask", authorizeResolution() { stages.push("resolve"); return true; }, approveResolved(manifest) {
    stages.push("approve");
    assert.ok(manifest.targets.some(target => target.id === "item"));
    assert.equal(JSON.stringify(manifest).includes("secret"), false);
    return true;
  } }));
  const result = await shell.exec("op read op://Team/Login/password");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(stages, ["resolve", "approve"]);
});

test("op run invokes registered virtual commands with isolated resolved environment", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { TOKEN: "op://Team/Login/password", KEEP: "yes" } });
  shell.register({ name: "capture", async execute(context) {
    assert.equal(context.env.TOKEN, "secret");
    assert.equal(context.env.KEEP, "yes");
    await context.stdout.write(encode(context.args.join("|")));
    return { exitCode: 7 };
  } });
  shell.use(opCommands({ backend: seed(), authorize: () => "allow" }));
  const result = await shell.exec("op run -- capture 'a b' c");
  assert.equal(result.exitCode, 7, result.stderr);
  assert.equal(result.stdout, "a b|c");
  assert.notEqual((await shell.exec("op run -- definitely-not-a-host-command")).exitCode, 0);
});

test("cancellation reaches backend without successful output", async () => {
  const controller = new AbortController();
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  shell.use(opCommands({ backend: { async execute(_request, context) {
    controller.abort(new Error("cancelled"));
    assert.equal(context.signal.aborted, true);
    context.signal.throwIfAborted();
  } }, authorize: () => "allow" }));
  let output = "";
  await assert.rejects(shell.exec("op vault list", { signal: controller.signal, stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } } }), { message: "cancelled" });
  assert.equal(output, "");
});

test("file writes fail closed on insufficient VFS capabilities and symlinks", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/target", encode("untouched"));
  await symlinkFusePath(fs, "/target", "/link");
  const shell = new Shell({ fs });
  shell.use(opCommands({ backend: seed(), authorize: () => "allow" }));
  assert.equal((await shell.exec("op read op://Team/Login/password --out-file /link --force")).exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "untouched");
  const core = fs;
  const getattr = core.getattr.bind(core);
  core.getattr = async (...args) => ({ ...await getattr(...args), permissions: false });
  assert.equal((await shell.exec("op read op://Team/Login/password --out-file /new")).exitCode, 1);
  await assert.rejects(statFusePath(fs, "/new"));
});

test("trusted chooser is forwarded only after both permission gates", async () => {
  const stages: string[] = [];
  const backend = createObjectBackend({ resources: { plugin: [{ id: "custom", name: "Custom" }] } });
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  shell.use(opCommands({ backend, authorize() { stages.push("authorize"); return "ask"; },
    authorizeResolution() { stages.push("resolution"); return true; },
    selectPlugin(candidates) { stages.push("select"); assert.ok(candidates.some(candidate => candidate.id === "custom")); return "custom"; },
    approveResolved(manifest) { stages.push("approve"); assert.ok(manifest.targets.some(target => target.id === "custom")); return true; },
  }));
  const result = await shell.exec("op plugin inspect --format json");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(stages, ["authorize", "resolution", "select", "approve"]);
});

test("resolved approval rejection and target replacement produce no secret output", async () => {
  for (const mutate of [false, true]) {
    const backend = seed();
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    shell.use(opCommands({ backend, authorize: () => "ask", authorizeResolution: () => true,
      async approveResolved() {
        if (mutate) await backend.execute({ resource: "item", action: "edit", args: ["item"], flags: { title: "Renamed" } }, { signal: new AbortController().signal });
        return mutate;
      },
    }));
    const result = await shell.exec("op read op://Team/Login/password");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
  }
});

test("registration requires explicit replacement", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  shell.register({ name: "op", execute: () => ({ exitCode: 19 }) });
  shell.use(opCommands({ backend: seed(), authorize: () => "allow", replace: true }));
  assert.equal((await shell.exec("op read op://Team/Login/password")).exitCode, 0);
  const duplicate = new Shell({ fs: createMemoryFuseFileSystem() });
  duplicate.use(opCommands({ backend: seed() }));
  duplicate.use(opCommands({ backend: seed() }));
  await assert.rejects(duplicate.exec("op --help"), { message: "Command already registered: op" });
});

test("nested virtual invocations inherit cwd, stdin bytes and stderr without changing shell environment", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const shell = new Shell({ fs, cwd: "/work", env: { TOKEN: "op://Team/Login/password" } });
  const bytes = Uint8Array.of(255, 0, 10);
  shell.register({ name: "consume", async execute(context) {
    assert.equal(context.cwd, "/work");
    assert.equal(context.env.TOKEN, "secret");
    for await (const chunk of context.stdin as AsyncIterable<Uint8Array>) await context.stdout.write(chunk);
    await context.stderr.write(encode("diagnostic"));
    return { exitCode: 0 };
  } });
  shell.register({ name: "checkenv", execute(context) {
    assert.equal(context.env.TOKEN, "op://Team/Login/password");
    return { exitCode: 0 };
  } });
  shell.use(opCommands({ backend: seed(), authorize: () => "allow" }));
  const result = await shell.exec("op run -- consume", { stdin: bytes });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.stdoutBytes, bytes);
  assert.equal(result.stderr, "diagnostic");
  assert.equal((await shell.exec("checkenv")).exitCode, 0);
});

test("op file uploads have no implicit 16 MiB ceiling", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(16 * 1024 * 1024 + 1);
  await writeFuseFile(fs, "/large", bytes);
  let size = 0;
  const shell = new Shell({ fs });
  shell.use(opCommands({ backend: { async execute(request) { size = (request.input as { content: Uint8Array }).content.byteLength; return { id: "large" }; } } }));
  try {
    const result = await shell.exec("op document create /large");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(size, bytes.byteLength);
  } finally { await shell.dispose(); }
});

test("pinned op templates support category creation without host schemas", async () => {
  const backend = createObjectBackend({ defaultVault: "demo", vaults: [{ id: "demo", name: "Demo" }] });
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  shell.use(opCommands({ backend, authorize: () => "allow" }));
  try {
    const template = await shell.exec("op item template get 'SSH Key' --format=json");
    assert.equal(template.exitCode, 0, template.stderr);
    assert.equal(JSON.parse(template.stdout).fields.find((field: { id: string }) => field.id === "private_key").type, "SSHKEY");
    const created = await shell.exec("op item create --category Server --title Example username=alice password=synthetic-secret --format=json");
    assert.equal(created.exitCode, 0, created.stderr);
    assert.equal(JSON.parse(created.stdout).category, "SERVER");
    const read = await shell.exec("op read op://Demo/Example/password");
    assert.equal(read.exitCode, 0, read.stderr);
    assert.equal(read.stdout, "synthetic-secret\n");
    assert.equal(backend.snapshot().items?.length, 1);
  } finally { await shell.dispose(); }
});

test("published op persists generated item lifecycle metadata through shell commands", async () => {
  let now = Date.parse("2026-12-15T12:00:00Z");
  const backend = createObjectBackend({ vaults: [{ id: "vault", name: "Team" }], clock: { now: () => now } });
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  shell.use(opCommands({ backend, authorize: () => "allow" }));
  const created = await shell.exec("op item create --title Example --category Login username=alice --format json");
  assert.equal(created.exitCode, 0, created.stderr);
  const item = JSON.parse(created.stdout);
  assert.equal(item.version, 1);
  assert.equal(item.created_at, "2026-12-15T12:00:00Z");
  assert.equal(item.updated_at, item.created_at);
  assert.equal(item.last_edited_by, "");
  now += 60_000;
  const edited = await shell.exec(`op item edit ${item.id} --title Updated --format json`);
  assert.equal(edited.exitCode, 0, edited.stderr);
  assert.equal(JSON.parse(edited.stdout).version, 2);
  assert.equal(JSON.parse(edited.stdout).updated_at, "2026-12-15T12:01:00Z");
  assert.equal(backend.snapshot().items?.[0]?.created_at, item.created_at);
  const field = await shell.exec(`op item get ${item.id} --fields username`);
  assert.equal(field.exitCode, 0, field.stderr);
  assert.equal(field.stdout, "alice\n");
});
