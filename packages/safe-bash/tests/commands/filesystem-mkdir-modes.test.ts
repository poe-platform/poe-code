import { statFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { fixture, run } from "./helpers.js";
import { Shell } from "../../src/shell/index.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";

const mkdir = filesystemCommands().find(command => command.name === "mkdir")!;

for (const warm of [false, true]) for (const args of ["-- -p", "-- --parents", "-- --", "-p -- -p", "--parents -- --parents", "-p -- -p --parents --", "--parents -- -p --parents --"]) {
  test(`mkdir preserves option-like operands in ${args} (warm=${warm})`, async context => {
    const fs = await fixture();
    const shell = new Shell({ fs: fs, cwd: "/work" }).register(mkdir);
    context.after(() => shell.dispose());
    if (warm) assert.equal((await shell.exec("")).exitCode, 0);
    const result = await shell.exec(`mkdir ${args}`);
    assert.equal(result.exitCode, 0, result.stderr);
    const operands = args.slice(args.indexOf("-- ") + 3).split(" ");
    for (const operand of operands) assert.equal((await statFusePath(fs, `/work/${operand}`)).type, "directory");
  });
}

for (const [mode, expected] of [["u=rwx,go=rx", 0o755], ["a=rx", 0o555], ["+t", 0o1777], ["g=u", 0o777], ["a+X", 0o777], ["700", 0o700]] as const) {
  test(`mkdir -m ${mode} creates the requested directory mode`, async () => {
    const fs = await fixture();
    const result = await run("mkdir", ["-p", "-m", mode, "parent/child"], { fs, commands: [mkdir] });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await statFusePath(fs, "/work/parent/child")).mode! & 0o7777, expected);
  });
}

// Recorded GNU mkdir modes: explicit modes start from 0777, independently of umask.
for (const mask of ["000", "022", "077", "002"]) {
  for (const [mode, expected] of [
    ["u+x", 0o777], ["g-w", 0o757], ["o-rwx", 0o770], ["u=rw", 0o677],
    ["g=u", 0o777], ["u+x,g-w", 0o757], ["750", 0o750], ["a=rx", 0o555],
    ["u=rwx,g=rx,o=", 0o750],
  ] as const) {
    test(`mkdir -m ${mode} starts from 0777 with umask ${mask}`, async context => {
      const fs = await fixture();
      const shell = new Shell({ fs, cwd: "/work" }).register(mkdir);
      context.after(() => shell.dispose());
      const result = await shell.exec(`umask ${mask}; mkdir -m '${mode}' made`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.equal((await statFusePath(fs, "/work/made")).mode! & 0o7777, expected);
    });
  }
}

test("mkdir explicit modes preserve default creation masks and existing parent modes", async context => {
  const fs = await fixture();
  const shell = new Shell({ fs: fs, cwd: "/work" }).register(mkdir);
  context.after(() => shell.dispose());
  const result = await shell.exec("umask 077; mkdir -p -m +t parent/child; mkdir -m u+rwx user; mkdir -m a=rx readonly; mkdir ordinary; mkdir -p -m g=u parent readonly");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(fs, "/work/parent")).mode! & 0o7777, 0o700);
  assert.equal((await statFusePath(fs, "/work/parent/child")).mode! & 0o7777, 0o1777);
  assert.equal((await statFusePath(fs, "/work/user")).mode! & 0o7777, 0o777);
  assert.equal((await statFusePath(fs, "/work/readonly")).mode! & 0o7777, 0o555);
  assert.equal((await statFusePath(fs, "/work/ordinary")).mode! & 0o7777, 0o700);
});

for (const [mask, ordinary, parent] of [["022", 0o755, 0o755], ["002", 0o775, 0o775], ["300", 0o477, 0o777]] as const) {
  test(`mkdir masks ordinary and recursive parent modes with umask ${mask}`, async context => {
    const fs = await fixture();
    const shell = new Shell({ fs, cwd: "/work" }).register(mkdir);
    context.after(() => shell.dispose());
    const result = await shell.exec(`umask ${mask}; mkdir ordinary; mkdir -p -m g-w parent/nested/child`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal((await statFusePath(fs, "/work/ordinary")).mode! & 0o7777, ordinary);
    assert.equal((await statFusePath(fs, "/work/parent")).mode! & 0o7777, parent);
    assert.equal((await statFusePath(fs, "/work/parent/nested")).mode! & 0o7777, parent);
    assert.equal((await statFusePath(fs, "/work/parent/nested/child")).mode! & 0o7777, 0o757);
  });
}

test("recursive mkdir does not partially mutate operands before fallback admission", async () => {
  const fs = await fixture({ blocked: "file" });
  const { filesystemCommands } = await import("../../src/commands/filesystem.js");
  const { toByteSource } = await import("../../src/contracts/index.js");
  const observed: boolean[] = [];
  const native = fs;
  const wrapper = new Proxy(native, {
    get(target, key) {
      if (key === "mkdir") return async (...args: Parameters<NonNullable<typeof native.mkdir>>) => {
        if (new TextDecoder().decode(args[1]) === "first") {
          observed.push(await statFusePath(fs, "/work/first").then(() => true, () => false));
        }
        return native.mkdir!(...args);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
  const result = await filesystemCommands().find(command => command.name === "mkdir")!.execute({
    command: "mkdir", args: ["-p", "first", "blocked/child"], cwd: "/work", env: {}, fs: wrapper,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(observed, [false]);
  assert.equal((await statFusePath(fs, "/work/first")).type, "directory");
});
