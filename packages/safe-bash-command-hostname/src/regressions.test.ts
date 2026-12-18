import { createDeviceFuseFileSystem, scopeFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, createReadOnlyFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments, type CommandContext, type CommandDefinition } from "safe-bash-contracts";
import { FsError } from "safe-bash-contracts/errors";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { createHostnameCommand } from "./index.js";

function context(args: string[] = []): CommandContext {
  return { command: "hostname", args: createCommandArguments(args).args, cwd: "/", env: { UID: "1000" },
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: createBytePipe().writable, stderr: createBytePipe().writable, signal: new AbortController().signal };
}
async function run(command: CommandDefinition, ctx: CommandContext) {
  let stdout = "", stderr = "";
  const result = await command.execute({ ...ctx,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  return { ...result, stdout, stderr };
}
test("oversized identity files fail with a diagnostic", async () => {
  for (const path of ['/etc/hostname']) {
    const ctx = context();
    await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
    await writeFuseFile(ctx.fs, path, new TextEncoder().encode("oversized"));
    const result = await run(createHostnameCommand({ limits: { maxFileBytes: 2 } }), ctx);
    assert.equal(result.exitCode, 1, path);
    assert.match(result.stderr, /size limit/);
    assert.equal(result.stdout, "");
  }
});
test("read failures preserve cancellation and unexpected errors", async () => {
  for (const path of ['/etc/hostname']) {
    for (const error of [new DOMException("cancelled", "AbortError"), Object.assign(new Error("budget"), { name: "BudgetExceededError" })]) {
      const ctx = context();
      await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
      await writeFuseFile(ctx.fs, path, new TextEncoder().encode("record"));
      const fs = { ...ctx.fs, async read() { throw error; } };
      await assert.rejects(run(createHostnameCommand(), { ...ctx, fs }), value => value === error);
    }
  }
});
test("hostname mutation stays in its filesystem", async () => {
  const command = createHostnameCommand({ allowSet: true });
  const ctx = context(["changed"]);
  assert.equal((await run(command, ctx)).exitCode, 0);
  assert.equal((await run(command, { ...ctx, args: createCommandArguments([]).args })).stdout, "changed\n");
  assert.equal((await run(command, context())).stdout, "sandbox\n");
});
for (const denied of [false, true]) {
  test(`session hostname skips ${denied ? "unreadable" : "oversized"} stale files`, async () => {
    const command = createHostnameCommand({ allowSet: true, limits: { maxFileBytes: 4 } });
    const ctx = context();
    await mkdirFusePath(ctx.fs, "/etc");
    await writeFuseFile(ctx.fs, "/etc/hostname", new TextEncoder().encode("stale-too-long\n"));
    let reads = 0;
    const fs = createReadOnlyFuseFileSystem({ ...ctx.fs,
      async read(...parameters: Parameters<typeof ctx.fs.read>) {
        reads++;
        if (denied) throw new FsError("EACCES");
        return ctx.fs.read(...parameters);
      },
    });
    const tenant = { ...ctx, fs };
    assert.deepEqual(await run(command, { ...tenant, args: ["new"] }), { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await run(command, tenant), { exitCode: 0, stdout: "new\n", stderr: "" });
    assert.deepEqual(await run(command, { ...tenant, args: ["--boot"] }), { exitCode: 0, stdout: "", stderr: "" });
    const reason = new Error("cancelled");
    await assert.rejects(run(command, { ...tenant, signal: AbortSignal.abort(reason) }), error => error === reason);
    const outputError = Object.assign(new Error("output budget"), { name: "BudgetExceededError" });
    await assert.rejects(async () => command.execute({ ...tenant, stdout: { async write() { throw outputError; } } }), error => error === outputError);
    assert.equal(reads, 0);
    const other = context();
    await mkdirFusePath(other.fs, "/etc");
    await writeFuseFile(other.fs, "/etc/hostname", new TextEncoder().encode("stale-too-long\n"));
    assert.deepEqual(await run(command, other), { exitCode: 1, stdout: "", stderr: "hostname: hostname file exceeds size limit\n" });
  });
}

test("hostname writes preserve budget and abort failures", async () => {
  for (const error of [new DOMException("cancelled", "AbortError"), Object.assign(new Error("budget"), { name: "BudgetExceededError" })]) {
    const ctx = { ...context(["changed"]), registerCleanup() {} };
    bindFileOutputBudget(ctx, () => ({ async write() { throw error; } }));
    await assert.rejects(run(createHostnameCommand({ allowSet: true }), ctx), value => value === error);
  }
});

test("abort during a completed read remains observable", async () => {
  const ctx = context();
  const controller = new AbortController();
  await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
  await writeFuseFile(ctx.fs, "/etc/hostname", new TextEncoder().encode("record"));
  const fs = { ...ctx.fs, async read() {
    controller.abort();
    return new Uint8Array();
  } };
  await assert.rejects(run(createHostnameCommand(), { ...ctx, fs, signal: controller.signal }), { name: "AbortError" });
});
test("read-only hostname fallback belongs to the filesystem", async () => {
  const command = createHostnameCommand({ allowSet: true });
  const ctx = context(["changed"]);
  const fs = { ...ctx.fs, async access() { throw new FsError("EROFS"); }, async mkdir() { throw new FsError("EROFS"); } };
  assert.equal((await run(command, { ...ctx, fs })).exitCode, 0);
  assert.equal((await run(command, { ...ctx, fs, args: createCommandArguments([]).args })).stdout, "changed\n");
  assert.equal((await run(command, context())).stdout, "sandbox\n");
});

for (const mode of [[], ["-y"]]) {
  test(`${mode.length ? "NIS domain" : "hostname"} survives command recreation on a read-only filesystem`, async () => {
    const ctx = context();
    await mkdirFusePath(ctx.fs, "/etc");
    await writeFuseFile(ctx.fs, "/etc/hostname", new TextEncoder().encode("old-file\n"));
    const readonly = createReadOnlyFuseFileSystem(ctx.fs);
    const view = () => scopeFuseFileSystem(createDeviceFuseFileSystem(readonly), () => {}, ctx.signal);
    const setter = createHostnameCommand({ allowSet: true });
    const reader = createHostnameCommand({ hostname: "configured" });
    assert.deepEqual(await run(setter, { ...ctx, fs: view(), args: [...mode, "changed"] }), {
      exitCode: 0, stdout: "", stderr: "",
    });
    const tenant = { ...ctx, fs: view(), args: mode, env: { HOSTNAME: "old-env" } };
    assert.deepEqual(await run(reader, tenant), { exitCode: 0, stdout: "changed\n", stderr: "" });
    assert.deepEqual(await run(createHostnameCommand(), tenant), { exitCode: 0, stdout: "changed\n", stderr: "" });
    assert.deepEqual(await run(reader, { ...tenant, args: [...mode, "denied"] }), {
      exitCode: 1, stdout: "", stderr: `hostname: you must be root to change the ${mode.length ? "NIS domain" : "host"} name\n`,
    });
    assert.deepEqual(await run(reader, tenant), { exitCode: 0, stdout: "changed\n", stderr: "" });
    assert.deepEqual(await run(reader, context(mode)), {
      exitCode: 0, stdout: mode.length ? "(none)\n" : "configured\n", stderr: "",
    });
    assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/etc/hostname")), "old-file\n");
  });
}

test("hostname changes override a stale HOSTNAME environment on writable and read-only filesystems", async () => {
  for (const readonly of [false, true]) {
    const command = createHostnameCommand({ allowSet: true });
    const ctx = context(["changed"]);
    await mkdirFusePath(ctx.fs, "/etc");
    await writeFuseFile(ctx.fs, "/etc/hostname", new TextEncoder().encode("old-file\n"));
    const fs = readonly ? { ...ctx.fs, async access() { throw new FsError("EROFS"); }, async mkdir() { throw new FsError("EROFS"); } } : ctx.fs;
    const tenant = { ...ctx, fs, env: { HOSTNAME: "old-env" } };
    assert.equal((await run(command, tenant)).exitCode, 0);
    assert.equal((await run(command, { ...tenant, args: [] })).stdout, "changed\n");
    assert.equal((await run(command, { ...context(), env: { HOSTNAME: "other-tenant" } })).stdout, "other-tenant\n");
  }
});

// hostname(1): -y selects the NIS domain for both NAME and -F FILE setters.
for (const args of [["-y", "example"], ["-y", "-F", "/name"]]) {
  test(`NIS setter preserves the hostname: ${args.join(" ")}`, async () => {
    const command = createHostnameCommand({ allowSet: true });
    const ctx = context(args);
    await mkdirFusePath(ctx.fs, "/etc");
    await writeFuseFile(ctx.fs, "/etc/hostname", new TextEncoder().encode("node.dns.test\n"));
    await writeFuseFile(ctx.fs, "/name", new TextEncoder().encode("# NIS domain\nexample\n"));
    assert.deepEqual(await run(command, { ...ctx, args: ["-y"] }), { exitCode: 0, stdout: "(none)\n", stderr: "" });
    assert.deepEqual(await run(command, ctx), { exitCode: 0, stdout: "", stderr: "" });
    for (const flag of ["-y", "--yp", "--nis"]) {
      assert.deepEqual(await run(command, { ...ctx, args: [flag] }), { exitCode: 0, stdout: "example\n", stderr: "" });
    }
    assert.deepEqual(await run(command, { ...ctx, args: [] }), { exitCode: 0, stdout: "node.dns.test\n", stderr: "" });
    assert.deepEqual(await run(command, { ...ctx, args: ["-d"] }), { exitCode: 0, stdout: "dns.test\n", stderr: "" });
    assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/etc/hostname")), "node.dns.test\n");
    assert.deepEqual(await run(command, { ...ctx, args: ["other.host"] }), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal((await run(command, { ...ctx, args: [] })).stdout, "other.host\n");
    assert.equal((await run(command, { ...ctx, args: ["-y"] })).stdout, "example\n");
    assert.equal((await run(command, context(["-y"]))).stdout, "(none)\n");
  });
}

test("NIS state works without filesystem writes or hostname reads", async () => {
  const command = createHostnameCommand({ allowSet: true, limits: { maxFileBytes: 2 } });
  const ctx = context();
  await mkdirFusePath(ctx.fs, "/etc");
  await writeFuseFile(ctx.fs, "/etc/hostname", new TextEncoder().encode("oversized-hostname\n"));
  const fs = { ...ctx.fs, async mkdir() { throw new FsError("EROFS"); }, async write() { throw new FsError("EROFS"); } };
  assert.deepEqual(await run(command, { ...ctx, fs, args: ["--nis", "example"] }), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(await run(command, { ...ctx, fs, args: ["-y"] }), { exitCode: 0, stdout: "example\n", stderr: "" });
  assert.deepEqual(await run(command, { ...ctx, fs, args: ["--yp", ""] }), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(await run(command, { ...ctx, fs, args: ["-y"] }), { exitCode: 0, stdout: "\n", stderr: "" });
});

test("NIS setters preserve permission, input limits, and cancellation", async () => {
  const ctx = context();
  await writeFuseFile(ctx.fs, "/name", new TextEncoder().encode("example\n"));
  const command = createHostnameCommand({ limits: { maxArgumentBytes: 20, maxFileBytes: 2 } });
  for (const [args, env, stderr] of [
    [["-y", "example"], ctx.env, "hostname: you must be root to change the NIS domain name\n"],
    [["-y", "-F", "/name"], { UID: "0" }, "hostname: hostname file exceeds size limit\n"],
    [["-y", "x".repeat(21)], { UID: "0" }, "hostname: argument budget exceeded\n"],
  ] as const) {
    assert.deepEqual(await run(command, { ...ctx, args, env }), { exitCode: 1, stdout: "", stderr });
    assert.equal((await run(command, { ...ctx, args: ["-y"] })).stdout, "(none)\n");
  }
  const reason = new Error("cancelled");
  await assert.rejects(run(command, { ...ctx, args: ["-y", "example"], env: { UID: "0" }, signal: AbortSignal.abort(reason) }), error => error === reason);
  assert.equal((await run(command, { ...ctx, args: ["-y"] })).stdout, "(none)\n");
  assert.deepEqual(await run(command, { ...ctx, args: ["-y", "example"], env: { UID: "0" } }), { exitCode: 0, stdout: "", stderr: "" });
});

test("hostname and NIS state survive invocation filesystem views", async () => {
  const command = createHostnameCommand({ allowSet: true });
  const ctx = context();
  const readonly = { ...ctx.fs, async access() { throw new FsError("EROFS"); }, async mkdir() { throw new FsError("EROFS"); } };
  const view = () => scopeFuseFileSystem(createDeviceFuseFileSystem(readonly), () => {}, ctx.signal);
  for (const args of [["node.dns.test"], ["-y", "example"]]) {
    assert.deepEqual(await run(command, { ...ctx, fs: view(), args }), { exitCode: 0, stdout: "", stderr: "" });
  }
  assert.deepEqual(await run(command, { ...ctx, fs: view(), args: ["-y"] }), { exitCode: 0, stdout: "example\n", stderr: "" });
  assert.deepEqual(await run(command, { ...ctx, fs: view(), args: [] }), { exitCode: 0, stdout: "node.dns.test\n", stderr: "" });
  assert.equal((await run(command, context(["-y"]))).stdout, "(none)\n");
});

for (const readonly of [false, true]) {
  for (const args of [[""], ["-F", "/empty"]]) {
    test(`empty hostname survives ${readonly ? "read-only" : "writable"} updates from ${JSON.stringify(args)}`, async () => {
      const command = createHostnameCommand({ allowSet: true, hostname: "configured" });
      const ctx = context();
      await mkdirFusePath(ctx.fs, "/etc");
      await writeFuseFile(ctx.fs, "/etc/hostname", new TextEncoder().encode("old-file\n"));
      await writeFuseFile(ctx.fs, "/empty", new Uint8Array());
      const fs = readonly ? createReadOnlyFuseFileSystem(ctx.fs) : ctx.fs;
      const tenant = { ...ctx, fs, env: { HOSTNAME: "old-env" } };
      assert.deepEqual(await run(command, { ...tenant, args }), { exitCode: 0, stdout: "", stderr: "" });
      assert.deepEqual(await run(command, tenant), { exitCode: 0, stdout: "\n", stderr: "" });
      assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/etc/hostname")), readonly ? "old-file\n" : "\n");
      assert.deepEqual(await run(createHostnameCommand(), tenant), { exitCode: 0, stdout: "\n", stderr: "" });
      assert.deepEqual(await run(command, context()), { exitCode: 0, stdout: "configured\n", stderr: "" });
      assert.deepEqual(await run(command, { ...tenant, args: ["restored"] }), { exitCode: 0, stdout: "", stderr: "" });
      assert.deepEqual(await run(command, tenant), { exitCode: 0, stdout: "restored\n", stderr: "" });
    });
  }
}
// hostname(1): resolver canonical name supplies -f/-d; -a lists aliases.
test("virtual host records supply canonical names, domains, aliases and local FQDNs", async () => {
  const ctx = { ...context(), env: { HOSTNAME: "node" } };
  const command = createHostnameCommand({ ipAddress: "192.0.2.10" });
  await mkdirFusePath(ctx.fs, "/etc");
  const hosts = "# virtual resolver\r\n127.0.0.1 localhost\n192.0.2.10 canonical.example.test node alias\tother # comment\n192.0.2.10 second.example.test second\n192.0.2.20 unrelated.example.test unrelated\n";
  await writeFuseFile(ctx.fs, "/etc/hosts", new TextEncoder().encode(hosts));
  for (const [args, stdout] of [
    [["-f"], "canonical.example.test\n"],
    [["-d"], "example.test\n"],
    [["-a"], "node alias other \n"],
    [["-A"], "canonical.example.test second.example.test \n"],
    [[], "node\n"],
    [["-s"], "node\n"],
    [["-i"], "192.0.2.10\n"],
  ] as const) {
    assert.deepEqual(await run(command, { ...ctx, args }), { exitCode: 0, stdout, stderr: "" });
  }
  assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/etc/hosts")), hosts);
  await writeFuseFile(ctx.fs, "/etc/hosts", new TextEncoder().encode("192.0.2.10 bare node\n"));
  assert.deepEqual(await run(command, { ...ctx, args: ["-d"] }), { exitCode: 0, stdout: "\n", stderr: "" });
  assert.deepEqual(await run(command, { ...ctx, args: ["-f"] }), { exitCode: 0, stdout: "bare\n", stderr: "" });
  assert.deepEqual(await run(command, { ...context(["-f"]) }), { exitCode: 0, stdout: "sandbox.vfs.local\n", stderr: "" });
});

test("virtual resolution failures and hosts file limits are observable", async () => {
  const ctx = { ...context(), env: { HOSTNAME: "missing" } };
  await mkdirFusePath(ctx.fs, "/etc");
  await writeFuseFile(ctx.fs, "/etc/hosts", new TextEncoder().encode("127.0.0.1 localhost\n"));
  for (const flag of ["-f", "-d", "-a"]) {
    assert.deepEqual(await run(createHostnameCommand(), { ...ctx, args: [flag] }), {
      exitCode: 1, stdout: "", stderr: "hostname: Name or service not known\n",
    });
  }
  assert.deepEqual(await run(createHostnameCommand({ limits: { maxFileBytes: 2 } }), { ...ctx, args: ["-f"] }), {
    exitCode: 1, stdout: "", stderr: "hostname: hosts file exceeds size limit\n",
  });
  assert.deepEqual(await run(createHostnameCommand({ limits: { maxFileBytes: 2 } }), ctx), {
    exitCode: 0, stdout: "missing\n", stderr: "",
  });
});

test("hosts resolution preserves read errors and cancellation", async () => {
  const ctx = context(["-f"]);
  await mkdirFusePath(ctx.fs, "/etc");
  await writeFuseFile(ctx.fs, "/etc/hosts", new TextEncoder().encode("127.0.0.1 sandbox\n"));
  for (const error of [new DOMException("cancelled", "AbortError"), Object.assign(new Error("budget"), { name: "BudgetExceededError" })]) {
    const fs = { ...ctx.fs, async read() { throw error; } };
    await assert.rejects(run(createHostnameCommand(), { ...ctx, fs }), value => value === error);
  }
  const controller = new AbortController();
  const fs = { ...ctx.fs, async read() { controller.abort(); return new Uint8Array(); } };
  await assert.rejects(run(createHostnameCommand(), { ...ctx, fs, signal: controller.signal }), { name: "AbortError" });
});

// Debian hostname(1): boot tolerates a missing/empty -F file and uses localhost
// only when no hostname is set. Other invocations keep the sandbox contract.
for (const args of [["-b"], ["--boot", "-F", "/missing"], ["-bF/empty"], ["--bo", "--fi=/empty"]]) {
  test(`boot establishes a missing hostname: ${args.join(" ")}`, async () => {
    const ctx = context(args);
    await mkdirFusePath(ctx.fs, "/etc");
    await writeFuseFile(ctx.fs, "/etc/hostname", new Uint8Array());
    await writeFuseFile(ctx.fs, "/empty", new TextEncoder().encode("# no hostname\n\n"));
    const command = createHostnameCommand({ allowSet: true });
    assert.deepEqual(await run(command, ctx), { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await run(command, { ...ctx, args: [] }), { exitCode: 0, stdout: "localhost\n", stderr: "" });
    assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/etc/hostname")), "localhost\n");
  });
}

test("boot preserves an existing name and accepts an explicit replacement", async () => {
  const ctx = context();
  const command = createHostnameCommand({ allowSet: true });
  await run(command, { ...ctx, args: ["existing"] });
  for (const args of [["-b"], ["--boot", "-F", "/missing"]]) {
    assert.deepEqual(await run(createHostnameCommand(), { ...ctx, args }), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal((await run(command, ctx)).stdout, "existing\n");
  }
  assert.deepEqual(await run(command, { ...ctx, args: ["--boot", "replacement"] }), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal((await run(command, ctx)).stdout, "replacement\n");
  assert.deepEqual(await run(command, { ...ctx, args: ["-F", "/missing"] }), {
    exitCode: 1, stdout: "", stderr: "hostname: No such file or directory\n",
  });
});

test("boot preserves permissions, file budgets, and cancellation", async () => {
  const ctx = context(["-b"]);
  await mkdirFusePath(ctx.fs, "/etc");
  await writeFuseFile(ctx.fs, "/etc/hostname", new Uint8Array());
  assert.deepEqual(await run(createHostnameCommand(), ctx), {
    exitCode: 1, stdout: "", stderr: "hostname: you must be root to change the host name\n",
  });
  await writeFuseFile(ctx.fs, "/name", new TextEncoder().encode("oversized"));
  assert.deepEqual(await run(createHostnameCommand({ allowSet: true, limits: { maxFileBytes: 2 } }), { ...ctx, args: ["-bF/name"] }), {
    exitCode: 1, stdout: "", stderr: "hostname: hostname file exceeds size limit\n",
  });
  const reason = new Error("cancelled");
  await assert.rejects(run(createHostnameCommand({ allowSet: true }), { ...ctx, signal: AbortSignal.abort(reason) }), error => error === reason);
  assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/etc/hostname")), "");
});

test("unique long options match full spellings and reject ambiguous or invalid arguments", async () => {
  const ctx = context();
  const command = createHostnameCommand();
  for (const [short, full] of [["--sh", "--short"], ["--fq", "--fqdn"], ["--all-f", "--all-fqdns"], ["--all-i", "--all-ip-addresses"], ["--do", "--domain"], ["--ni", "--nis"], ["--he", "--help"], ["--ver", "--version"]]) {
    assert.deepEqual(await run(command, { ...ctx, args: [short!] }), await run(command, { ...ctx, args: [full!] }));
  }
  for (const args of [["--all"], ["--f"], ["--bo=yes"], ["--sh=yes"], ["--unknown"], ["--fi"]]) {
    const result = await run(command, { ...ctx, args });
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  }
  assert.deepEqual(await run(createHostnameCommand({ allowSet: true }), { ...ctx, args: ["--", "--bo"] }), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal((await run(command, ctx)).stdout, "--bo\n");
});

// File-input failures follow the command's diagnostic/exit-result contract.
for (const [code, reason] of [
  ["EACCES", "Permission denied"],
  ["EISDIR", "Is a directory"],
  ["ELOOP", "Too many levels of symbolic links"],
  ["ENOTDIR", "Not a directory"],
  ["EPERM", "Operation not permitted"],
  ["EIO", "Input/output error"],
  ["ENAMETOOLONG", "File name too long"],
  ["ENOENT", "No such file or directory"],
] as const) {
  for (const args of [[], ["-F", "/etc/hostname"], ["-y", "-F", "/etc/hostname"]]) {
    test(`hostname ${JSON.stringify(args)} reports ${code} without changing identity`, async () => {
      const ctx = context(args);
      await mkdirFusePath(ctx.fs, "/etc");
      await writeFuseFile(ctx.fs, "/etc/hostname", new TextEncoder().encode("original\n"));
      let fail = true;
      const fs = { ...ctx.fs, async read(...parameters: Parameters<typeof ctx.fs.read>) {
        if (fail) throw new FsError(code);
        return ctx.fs.read(...parameters);
      } };
      const command = createHostnameCommand({ allowSet: true, hostname: "configured" });
      const tenant = { ...ctx, fs };
      assert.deepEqual(await run(command, { ...tenant, args: ["-y", "original-nis"] }), {
        exitCode: 0, stdout: "", stderr: "",
      });
      assert.deepEqual(await run(command, tenant), code === "ENOENT" && args.length === 0
        ? { exitCode: 0, stdout: "configured\n", stderr: "" }
        : { exitCode: 1, stdout: "", stderr: `hostname: ${reason}\n` });
      fail = false;
      assert.deepEqual(await run(command, { ...tenant, args: [] }), {
        exitCode: 0, stdout: "original\n", stderr: "",
      });
      assert.equal((await run(command, { ...tenant, args: ["-y"] })).stdout, "original-nis\n");
      assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/etc/hostname")), "original\n");
    });
  }
}

test("file setters preserve unexpected read errors and abort reasons", async () => {
  for (const args of [["-F", "/name"], ["-y", "-F", "/name"]]) {
    const ctx = context(args);
    await writeFuseFile(ctx.fs, "/name", new TextEncoder().encode("changed\n"));
    for (const error of [new Error("unexpected"), Object.assign(new Error("budget"), { name: "BudgetExceededError" })]) {
      const fs = { ...ctx.fs, async read() { throw error; } };
      await assert.rejects(run(createHostnameCommand({ allowSet: true }), { ...ctx, fs }), value => value === error);
    }
    const controller = new AbortController();
    const reason = new Error("cancelled during read");
    const fs = { ...ctx.fs, async read() {
      controller.abort(reason);
      throw new FsError("EACCES");
    } };
    await assert.rejects(run(createHostnameCommand({ allowSet: true }), {
      ...ctx, fs, signal: controller.signal,
    }), value => value === reason);
  }
});

test("boot initializes a read-only unnamed filesystem and preserves other tenants", async () => {
  const ctx = context(["--boot", "-F", "/missing"]);
  await mkdirFusePath(ctx.fs, "/etc");
  await writeFuseFile(ctx.fs, "/etc/hostname", new TextEncoder().encode("(none)\n"));
  const fs = createReadOnlyFuseFileSystem(ctx.fs);
  const command = createHostnameCommand({ allowSet: true });
  assert.deepEqual(await run(command, { ...ctx, fs }), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal((await run(createHostnameCommand(), { ...ctx, fs, args: [] })).stdout, "localhost\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/etc/hostname")), "(none)\n");
  assert.equal((await run(command, context())).stdout, "sandbox\n");
});

test("boot accepts a populated file and does not hide read or output failures", async () => {
  const ctx = context(["--bo", "--fi", "/name"]);
  await writeFuseFile(ctx.fs, "/name", new TextEncoder().encode("# configured host\nfrom-file\n"));
  const command = createHostnameCommand({ allowSet: true });
  assert.deepEqual(await run(command, ctx), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal((await run(command, { ...ctx, args: [] })).stdout, "from-file\n");
  const fs = { ...ctx.fs, async read() { throw new FsError("EACCES"); } };
  assert.deepEqual(await run(command, { ...ctx, fs }), { exitCode: 1, stdout: "", stderr: "hostname: Permission denied\n" });
  const reason = Object.assign(new Error("budget"), { name: "BudgetExceededError" });
  const limited = { ...ctx, registerCleanup() {} };
  bindFileOutputBudget(limited, () => ({ async write() { throw reason; } }));
  await assert.rejects(run(command, limited), error => error === reason);
  assert.equal((await run(command, { ...ctx, args: [] })).stdout, "from-file\n");
});

for (const [flags, stdout] of [
  [["-a", "--alias", "--aliases", "--ali"], "node other \n"],
  [["-i", "--ip-address", "--ip-addresses", "--ip"], "192.0.2.17\n"],
] as const) {
  test(`GNU hostname spellings share the virtual output: ${flags.join(" ")}`, async () => {
    const ctx = context();
    await mkdirFusePath(ctx.fs, "/etc");
    await writeFuseFile(ctx.fs, "/etc/hosts", new TextEncoder().encode("192.0.2.17 node.example node other\n"));
    const command = createHostnameCommand({ hostname: "node", ipAddress: "192.0.2.17" });
    for (const flag of flags) {
      assert.deepEqual(await run(command, { ...ctx, args: [flag] }), {
        exitCode: 0, stdout, stderr: "",
      }, flag);
    }
  });
}

test("hostname rejects an unknown plural long option", async () => {
  assert.deepEqual(await run(createHostnameCommand(), context(["--aliases-unknown"])), {
    exitCode: 1, stdout: "", stderr: "hostname: unrecognized option '--aliases-unknown'\n",
  });
});
