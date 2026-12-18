import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, evaluateCommandSupport, toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { createGrepAliases } from "./aliases.js";
import { createGrepCommand } from "./index.js";

// Expected output and statuses qualified against GNU grep 3.11 with LC_ALL=C.
const cases = [
  { args: ["needle", "src"], output: "src/a.ts:needle\nsrc/nested/b.ts:needle\nsrc/nested/c.txt:needle\n" },
  { args: ["-n", "-i", "needle", "src"], output: "src/a.ts:1:Needle\nsrc/a.ts:2:needle\nsrc/nested/b.ts:1:needle\nsrc/nested/c.txt:1:needle\n" },
  { args: ["--include=*.ts", "needle", "src"], output: "src/a.ts:needle\nsrc/nested/b.ts:needle\n" },
  { args: ["-h", "needle", "-"], output: "needle stdin\n" },
  { args: ["missing", "src"], output: "", code: 1 },
];

for (const { args, output, code = 0 } of cases) {
  test(`rgrep ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/src/nested", { recursive: true });
    for (const path of ["src/a.ts", "src/nested/b.ts", "src/nested/c.txt"]) {
      await writeFuseFile(fs, `/${path}`, await readFile(new URL(`../fixtures/rgrep/${path}`, import.meta.url)));
    }
    const command = createGrepAliases(createGrepCommand()).find(command => command.name === "rgrep");
    assert.ok(command, "rgrep is registered");
    const values = createCommandArguments(args);
    let stdout = "", stderr = "";
    const result = await command.execute({
      command: "rgrep", args: values.args, argumentValues: values, fs: fs, cwd: "/", env: {},
      stdin: toByteSource("needle stdin\nother\n"), stdinIsDefault: false,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: code, stdout: output, stderr: "" });
  });
}

for (const [name, flag] of [["egrep", "-E"], ["fgrep", "-F"], ["rgrep", "-r"]]) {
  test(`${name} preserves inherited stdin provenance and binds invocation and cleanup hooks`, async () => {
    const context = Object.assign(Object.create({ stdinIsDefault: false }), {
      args: ["needle"],
      invoke(this: unknown) { assert.equal(this, context); },
      registerCleanup(this: unknown) { assert.equal(this, context); },
    }) as CommandContext;
    const command = createGrepAliases({ name: "grep", async execute(forwarded) {
      assert.deepEqual(forwarded.args, [flag, "needle"]);
      assert.equal(forwarded.stdinIsDefault, false);
      await forwarded.invoke!("true", []);
      forwarded.registerCleanup!(() => {});
      return { exitCode: 0 };
    } }).find(command => command.name === name);
    assert.ok(command, `${name} is registered`);
    await command.execute(context);
  });
}

for (const command of createGrepAliases(createGrepCommand())) {
  test(`${command.name} reads explicit stdin without filesystem operations`, async () => {
    let stdout = "", stderr = "";
    const result = await command.execute({
      command: command.name, args: ["needle", "-"], cwd: "/", env: {}, fs: {} as FuseFileSystem,
      stdin: toByteSource("needle\nother\n"), stdinIsDefault: false,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "needle\n", stderr: "" });
  });
}

// Deliberately incomplete adapters exercise inspection of missing operations.
for (const [name, fs] of Object.entries({
  empty: {} as FuseFileSystem,
  "read-only": {
    lookup() { assert.fail("support inspection must not look up files"); },
    open() { assert.fail("support inspection must not open files"); },
    read() { assert.fail("support inspection must not read files"); },
    release() { assert.fail("support inspection must not release files"); },
  } as unknown as FuseFileSystem,
  memory: createMemoryFuseFileSystem(),
} satisfies Record<string, FuseFileSystem>)) {
  test(`grep aliases preserve requirement identity and support on ${name} filesystem`, () => {
    const grep = createGrepCommand();
    const support = evaluateCommandSupport(grep, fs);
    assert.equal(support.declared, true);
    assert.ok(support.modes.length > 0);
    for (const command of createGrepAliases(grep)) {
      assert.equal(command.filesystemRequirements, grep.filesystemRequirements, command.name);
      assert.deepEqual(evaluateCommandSupport(command, fs), support, command.name);
    }
  });
}
