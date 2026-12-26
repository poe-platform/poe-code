import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments, type CommandContext, type CommandDefinition } from "safe-bash-contracts";
import { FsError } from "safe-bash-contracts/errors";
import { createIdCommand } from "./index.js";

function context(args: string[] = []): CommandContext {
  return { command: "id", args: createCommandArguments(args).args, cwd: "/", env: { UID: "1000" },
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
  for (const path of ['/etc/passwd', '/etc/group']) {
    const ctx = context();
    await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
    await writeFuseFile(ctx.fs, path, new TextEncoder().encode("oversized"));
    const result = await run(createIdCommand({ limits: { maxPasswdBytes: 2 } }), ctx);
    assert.equal(result.exitCode, 1, path);
    assert.match(result.stderr, /size limit/);
    assert.equal(result.stdout, "");
  }
});
test("read failures preserve cancellation and unexpected errors", async () => {
  for (const path of ['/etc/passwd', '/etc/group']) {
    for (const error of [new DOMException("cancelled", "AbortError"), Object.assign(new Error("budget"), { name: "BudgetExceededError" })]) {
      const ctx = context();
      await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
      await writeFuseFile(ctx.fs, path, new TextEncoder().encode("record"));
      const fs = { ...ctx.fs, async read() { throw error; } };
      await assert.rejects(run(createIdCommand(), { ...ctx, fs }), value => value === error);
    }
  }
});

test("abort during a completed read remains observable", async () => {
  const ctx = context();
  const controller = new AbortController();
  await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
  await writeFuseFile(ctx.fs, "/etc/passwd", new TextEncoder().encode("record"));
  const fs = { ...ctx.fs, async read() {
    controller.abort();
    return new Uint8Array();
  } };
  await assert.rejects(run(createIdCommand(), { ...ctx, fs, signal: controller.signal }), { name: "AbortError" });
});

// GNU id 9.7 resolves process names by numeric IDs. A USER operand selects
// an account whose real and effective IDs are both its passwd IDs.
test("passwd names cannot replace configured process IDs", async () => {
  const ctx = { ...context(), env: { UID: "1000", USER: "alice", GID: "1100" } };
  await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
  const passwd = "alice:x:2000:2200::/:/bin/sh\n";
  await writeFuseFile(ctx.fs, "/etc/passwd", new TextEncoder().encode(passwd));
  for (const [flag, stdout] of [["-ur", "1000\n"], ["-u", "1000\n"], ["-gr", "1100\n"], ["-g", "1100\n"], ["-G", "1100\n"]]) {
    assert.deepEqual(await run(createIdCommand(), { ...ctx, args: createCommandArguments([flag!]).args }),
      { exitCode: 0, stdout, stderr: "" });
  }
  assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/etc/passwd")), passwd);
});

test("process real and effective names follow their respective IDs", async () => {
  const ctx = context();
  await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
  await writeFuseFile(ctx.fs, "/etc/passwd", new TextEncoder().encode(
    "alice:x:1000:1000::/:/bin/sh\nbob:x:2000:2000::/:/bin/sh\n"));
  await writeFuseFile(ctx.fs, "/etc/group", new TextEncoder().encode(
    "users:x:1000:\nadmins:x:2000:\nextra:x:3000:alice\n"));
  for (const [args, stdout] of [
    [["-un"], "alice\n"], [["-gn"], "users\n"], [["-Gn"], "users extra\n"],
    [[], "uid=1000(alice) gid=1000(users) groups=1000(users),3000(extra)\n"],
    [["-u", "bob"], "2000\n"], [["-gn", "bob"], "admins\n"],
  ] as const) {
    assert.deepEqual(await run(createIdCommand(), { ...ctx, args: createCommandArguments([...args]).args }),
      { exitCode: 0, stdout, stderr: "" });
  }
  const command = createIdCommand({ euid: 2000, egid: 2000, groups: [{ gid: 3000, name: "old" }] });
  for (const [flag, stdout] of [["-un", "bob\n"], ["-urn", "alice\n"], ["-gn", "admins\n"], ["-grn", "users\n"], ["-Gn", "users admins extra\n"]]) {
    assert.deepEqual(await run(command, { ...ctx, args: createCommandArguments([flag!]).args }),
      { exitCode: 0, stdout, stderr: "" });
  }
});

test("group names resolve without a passwd account and cannot replace process GIDs", async () => {
  const ctx = context();
  await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
  await writeFuseFile(ctx.fs, "/etc/group", new TextEncoder().encode("staff:x:1100:\nadmins:x:2200:\n"));
  const command = createIdCommand({ gid: 1100, egid: 2200 });
  for (const [flag, stdout] of [["-gn", "admins\n"], ["-grn", "staff\n"]]) {
    assert.deepEqual(await run(command, { ...ctx, args: createCommandArguments([flag!]).args }),
      { exitCode: 0, stdout, stderr: "" });
  }
  await writeFuseFile(ctx.fs, "/etc/passwd", new TextEncoder().encode("alice:x:1000:9999::/:/bin/sh\n"));
  assert.deepEqual(await run(command, { ...ctx, args: createCommandArguments(["-gr"]).args }),
    { exitCode: 0, stdout: "1100\n", stderr: "" });
});

test("named and numeric accounts use real IDs for effective output", async () => {
  const command = createIdCommand({ accounts: [{
    uid: 2000, euid: 3000, user: "alice", euser: "bob",
    gid: 2100, egid: 3100, group: "staff", egroup: "admins",
  }] });
  for (const spec of ["alice", "2000"]) {
    for (const [flags, stdout] of [
      [["-u"], "2000\n"], [["-ur"], "2000\n"], [["-un"], "alice\n"],
      [["-g"], "2100\n"], [["-gr"], "2100\n"], [["-gn"], "staff\n"],
      [["-G"], "2100\n"], [[], "uid=2000(alice) gid=2100(staff) groups=2100(staff)\n"],
    ] as const) {
      assert.deepEqual(await run(command, context([...flags, spec])), { exitCode: 0, stdout, stderr: "" });
    }
  }
  assert.deepEqual(await run(command, context(["-u", "missing", "alice"])),
    { exitCode: 1, stdout: "2000\n", stderr: "id: 'missing': no such user\n" });
});

// GNU coreutils 9.7 group-list.c prints the real GID, a distinct effective
// GID, then the remaining groups without repeating either primary GID.
test("group lists include primary IDs before distinct supplementary groups", async () => {
  for (const groups of [
    undefined,
    [],
    [{ gid: 3000, name: "extra" }, { gid: 3000, name: "extra" }],
    [{ gid: 3000, name: "extra" }, { gid: 2000, name: "sandbox" }, { gid: 1000, name: "users" }],
  ]) {
    const command = createIdCommand({ gid: 1000, egid: 2000, group: "users", groups });
    const extra = groups?.some(group => group.gid === 3000);
    for (const [args, stdout] of [
      [["-G"], extra ? "1000 2000 3000\n" : "1000 2000\n"],
      [["-Gr"], extra ? "1000 2000 3000\n" : "1000 2000\n"],
      [["-Gnz"], extra ? "users\0sandbox\0extra\0" : "users\0sandbox\0"],
      [["-g"], "2000\n"],
      [["-gr"], "1000\n"],
    ] as const) {
      assert.deepEqual(await run(command, context([...args])), { exitCode: 0, stdout, stderr: "" });
    }
  }
  assert.deepEqual(await run(createIdCommand({ groups: [{ gid: 1000, name: "sandbox" }] }), context(["-G"])),
    { exitCode: 0, stdout: "1000\n", stderr: "" });
});

test("VFS names preserve configured process groups while user operands use account membership", async () => {
  const ctx = context();
  const passwd = "alice:x:1000:1000::/:/bin/sh\n";
  const group = "users:x:1000:\nadmins:x:2000:\nextra:x:3000:\naccount-only:x:4000:alice\n";
  await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
  await writeFuseFile(ctx.fs, "/etc/passwd", new TextEncoder().encode(passwd));
  await writeFuseFile(ctx.fs, "/etc/group", new TextEncoder().encode(group));
  for (const groups of [[], [{ gid: 3000, name: "old" }]]) {
    const command = createIdCommand({ gid: 1000, egid: 2000, groups });
    for (const [args, stdout] of [
      [["-Gn"], groups.length ? "users admins extra\n" : "users admins\n"],
      [["-G", "alice"], "1000 4000\n"],
    ] as const) {
      assert.deepEqual(await run(command, { ...ctx, args: createCommandArguments([...args]).args }),
        { exitCode: 0, stdout, stderr: "" });
    }
  }
  assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/etc/passwd")), passwd);
  assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/etc/group")), group);
});

test("configured named accounts include their primary group even when omitted from groups", async () => {
  const command = createIdCommand({ accounts: [{
    uid: 2000, gid: 2100, user: "alice", group: "staff", groups: [{ gid: 3000, name: "extra" }],
  }] });
  for (const spec of ["alice", "2000"]) {
    assert.deepEqual(await run(command, context(["-Gn", spec])),
      { exitCode: 0, stdout: "staff extra\n", stderr: "" });
  }
});

// GNU coreutils 9.7 id.c print_stuff terminates every -Gz record with two
// NULs when more than one user operand was supplied, including failed lookups.
test("zero-delimited group lists preserve multi-user record boundaries", async () => {
  const command = createIdCommand({ groups: [{ gid: 2000, name: "extra" }] });
  for (const [args, stdout, exitCode, stderr] of [
    [["-Gz", "root", "sandbox"], "0\0\0" + "1000\0" + "2000\0\0", 0, ""],
    [["--groups", "--zero", "--name", "sandbox", "root"], "sandbox\0extra\0\0root\0\0", 0, ""],
    [["-Gz", "root", "missing"], "0\0\0", 1, "id: 'missing': no such user\n"],
    [["-Gz", "root", "root"], "0\0\0" + "0\0\0", 0, ""],
    [["-Gz", "root"], "0\0", 0, ""],
    [["-Gz"], "1000\0" + "2000\0", 0, ""],
    [["-G", "root", "sandbox"], "0\n1000 2000\n", 0, ""],
    [["-uz", "root", "sandbox"], "0\0" + "1000\0", 0, ""],
    [["-gz", "root", "sandbox"], "0\0" + "1000\0", 0, ""],
  ] as const) {
    assert.deepEqual(await run(command, context([...args])),
      { exitCode, stdout, stderr }, args.join(" "));
  }
});


test("identity file quotas bound reads before allocation and allow the exact byte limit", async () => {
  for (const path of ["/etc/passwd", "/etc/group"]) {
    const ctx = context([path === "/etc/passwd" ? "-un" : "-gn"]);
    const content = path === "/etc/passwd" ? "élise:x:1000:1000::/:/bin/sh\n" : "users:x:1000:\n";
    const bytes = new TextEncoder().encode(content);
    await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
    await writeFuseFile(ctx.fs, path, bytes);
    for (const maxPasswdBytes of [bytes.length - 1, bytes.length]) {
      let readBytes = 0;
      const fs = { ...ctx.fs, async read(...args: Parameters<typeof ctx.fs.read>) {
        const chunk = await ctx.fs.read(...args);
        readBytes += chunk.byteLength;
        return chunk;
      } };
      const result = await run(createIdCommand({ limits: { maxPasswdBytes } }), { ...ctx, fs });
      if (maxPasswdBytes < bytes.length) {
        assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: `id: ${path} exceeds size limit\n` });
        assert.equal(readBytes, 0, "reject oversized regular files before reading their contents");
      } else {
        assert.deepEqual(result, { exitCode: 0, stdout: path === "/etc/passwd" ? "élise\n" : "users\n", stderr: "" });
      }
    }
    assert.deepEqual(await readFuseFile(ctx.fs, path), bytes);
  }
});


test("current numeric IDs and context never access account files", async () => {
  const identities = [
    { options: { context: "virtual_context" }, env: {}, uid: 1000, euid: 1000, gid: 1000, egid: 1000, context: "virtual_context" },
    { options: {}, env: { UID: "1234", EUID: "2345", GID: "3456", EGID: "4567", SELINUX_CONTEXT: "env_context" },
      uid: 1234, euid: 2345, gid: 3456, egid: 4567, context: "env_context" },
    { options: { uid: 10, euid: 20, gid: 30, egid: 40, context: "test_context" }, env: { UID: "9999" },
      uid: 10, euid: 20, gid: 30, egid: 40, context: "test_context" },
  ];
  for (const identity of identities) {
    for (const [flag, value] of [
      ["-u", identity.euid], ["-ur", identity.uid], ["-g", identity.egid], ["-gr", identity.gid],
      ["-Z", identity.context],
    ] as const) {
      for (const zero of [false, true]) {
        const ctx = context([flag, ...(zero ? ["-z"] : [])]);
        let lookups = 0, reads = 0;
        const fs = { ...ctx.fs,
          async lookup() { lookups++; throw new FsError("EACCES"); },
          async read() { reads++; throw new FsError("EACCES"); },
        };
        assert.deepEqual(await run(createIdCommand(identity.options), { ...ctx, env: identity.env, fs }),
          { exitCode: 0, stdout: `${value}${zero ? "\0" : "\n"}`, stderr: "" }, flag);
        assert.equal(lookups, 0);
        assert.equal(reads, 0);
      }
    }
  }
});

test("current numeric IDs and context ignore irrelevant file size limits", async () => {
  const ctx = context();
  await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
  for (const path of ["/etc/passwd", "/etc/group"]) {
    await writeFuseFile(ctx.fs, path, new TextEncoder().encode("12345"));
  }
  const command = createIdCommand({ context: "test_context", limits: { maxPasswdBytes: 4 } });
  for (const flag of ["-u", "-ur", "-g", "-gr", "-Z"]) {
    assert.deepEqual(await run(command, { ...ctx, args: createCommandArguments([flag]).args }),
      { exitCode: 0, stdout: flag === "-Z" ? "test_context\n" : "1000\n", stderr: "" });
  }
});

test("named numeric IDs read passwd without accessing group memberships", async () => {
  const ctx = context();
  const passwd = "alice:x:2000:20::/:/bin/sh\n";
  await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
  await writeFuseFile(ctx.fs, "/etc/passwd", new TextEncoder().encode(passwd));
  await writeFuseFile(ctx.fs, "/etc/group", new TextEncoder().encode("extra:x:30:alice\n".repeat(100)));
  for (const [flag, stdout] of [["-u", "2000\n"], ["-ur", "2000\n"], ["-g", "20\n"], ["-gr", "20\n"]]) {
    let passwdLookups = 0, groupLookups = 0, readBytes = 0;
    const fs = { ...ctx.fs,
      async lookup(...args: Parameters<typeof ctx.fs.lookup>) {
        const name = new TextDecoder().decode(args[1]);
        if (name === "passwd") passwdLookups++;
        if (name === "group") { groupLookups++; throw new FsError("EACCES"); }
        return ctx.fs.lookup(...args);
      },
      async read(...args: Parameters<typeof ctx.fs.read>) {
        const bytes = await ctx.fs.read(...args);
        readBytes += bytes.byteLength;
        return bytes;
      },
    };
    assert.deepEqual(await run(createIdCommand({ limits: { maxPasswdBytes: passwd.length } }),
      { ...ctx, fs, args: createCommandArguments([flag!, "alice"]).args }), { exitCode: 0, stdout, stderr: "" });
    assert.ok(passwdLookups > 0);
    assert.equal(groupLookups, 0);
    assert.equal(readBytes, passwd.length);
  }
});

test("username queries never access oversized or unreadable group files", async () => {
  const ctx = context();
  const passwd = "alice:x:1000:20::/:/bin/sh\n";
  await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
  await writeFuseFile(ctx.fs, "/etc/passwd", Buffer.from(passwd));
  await writeFuseFile(ctx.fs, "/etc/group", Buffer.from("staff:x:20:alice\n".repeat(100)));
  try {
    for (const denied of [false, true]) {
      for (const flags of [["-un"], ["-urn"], ["--user", "--name"], ["--user", "--real", "--name"]]) {
        for (const operands of [[], ["alice"], ["+1000"]]) {
          let groupLookups = 0, readBytes = 0;
          const fs = { ...ctx.fs,
            async lookup(...args: Parameters<typeof ctx.fs.lookup>) {
              if (new TextDecoder().decode(args[1]) === "group") {
                groupLookups++;
                if (denied) throw new FsError("EACCES");
              }
              return ctx.fs.lookup(...args);
            },
            async read(...args: Parameters<typeof ctx.fs.read>) {
              const bytes = await ctx.fs.read(...args);
              readBytes += bytes.byteLength;
              return bytes;
            },
          };
          assert.deepEqual(await run(createIdCommand({ limits: { maxPasswdBytes: passwd.length } }),
            { ...ctx, fs, args: createCommandArguments([...flags, ...operands]).args }),
          { exitCode: 0, stdout: "alice\n", stderr: "" });
          assert.equal(groupLookups, 0);
          assert.equal(readBytes, passwd.length);
        }
      }
    }
  } finally { await ctx.fs.destroy(); }
});

test("group output still requires readable group files within the quota", async () => {
  const ctx = context();
  const passwd = "alice:x:1000:20::/:/bin/sh\n";
  await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
  await writeFuseFile(ctx.fs, "/etc/passwd", Buffer.from(passwd));
  await writeFuseFile(ctx.fs, "/etc/group", Buffer.from("staff:x:20:\nextra:x:30:alice\n"));
  try {
    for (const [flags, stdout] of [
      [["-gn"], "staff\n"], [["-Gn"], "staff extra\n"],
      [[], "uid=1000(alice) gid=20(staff) groups=20(staff),30(extra)\n"],
    ] as const) {
      for (const operands of [[], ["alice"]]) {
        const args = createCommandArguments([...flags, ...operands]).args;
        assert.deepEqual(await run(createIdCommand({ gid: 20 }), { ...ctx, args }),
          { exitCode: 0, stdout, stderr: "" });
        assert.deepEqual(await run(createIdCommand({ gid: 20, limits: { maxPasswdBytes: passwd.length } }), { ...ctx, args }),
          { exitCode: 1, stdout: "", stderr: "id: /etc/group exceeds size limit\n" });
        const fs = { ...ctx.fs, async lookup(...lookupArgs: Parameters<typeof ctx.fs.lookup>) {
          if (new TextDecoder().decode(lookupArgs[1]) === "group") throw new FsError("EACCES");
          return ctx.fs.lookup(...lookupArgs);
        } };
        await assert.rejects(run(createIdCommand({ gid: 20 }), { ...ctx, fs, args }), { code: "EACCES" });
      }
    }
  } finally { await ctx.fs.destroy(); }
});
