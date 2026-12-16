import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createEnableCommand } from "./index.js";

test("enable bounds arguments, builtin inventory and output", async () => {
  const context = { args: [], signal: new AbortController().signal,
    stdout: { write() { assert.fail("output must be admitted first"); } },
  } as unknown as CommandContext;
  const builtins = new Set(["test"]);
  await assert.rejects(async () => createEnableCommand({ builtins, limits: { maxOutputBytes: 1 } }).execute(context), /output limit/);
  await assert.rejects(async () => createEnableCommand({ builtins, limits: { maxBuiltins: 0 } }).execute(context), /builtin limit/);
  await assert.rejects(async () => createEnableCommand({ builtins, limits: { maxArgumentBytes: 1 } }).execute({ ...context, args: ["test"] }), /argument limit/);
});

test("enable reports invalid names while applying valid operands", async () => {
  const disabled = new Set<string>();
  let stderr = "";
  const context = { args: ["-n", "missing", "test"], signal: new AbortController().signal,
    stderr: { write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
  } as unknown as CommandContext;
  const result = await createEnableCommand({ builtins: new Set(["test"]), disabled }).execute(context);
  assert.equal(result.exitCode, 1);
  assert.equal(stderr, "enable: missing: not a shell builtin\n");
  assert.deepEqual([...disabled], ["test"]);
});

// GNU Bash 5.2.21: enable -s, including Bash's special `source` alias.
const specialListing = `enable .
enable :
enable break
enable continue
enable eval
enable exec
enable exit
enable export
enable readonly
enable return
enable set
enable shift
enable source
enable times
enable trap
enable unset
`;

test("enable -s lists the available Bash special builtins", async () => {
  let stdout = "";
  let stderr = "";
  const context = { args: ["-s"], signal: new AbortController().signal,
    stdout: { write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
  } as unknown as CommandContext;
  const builtins = new Set(["unset", "trap", "times", "source", "shift", "set", "return", "readonly", "export", "exit", "exec", "eval", "continue", "break", ":", ".", "echo", "enable", "test", "custom"]);
  const result = await createEnableCommand({ builtins }).execute(context);
  assert.equal(result.exitCode, 0);
  assert.equal(stdout, specialListing);
  assert.equal(stderr, "");
});

for (const [args, expected] of [
  [["-s"], "enable :\n"],
  [["-sn"], "enable -n export\n"],
  [["-s", "-a"], "enable :\nenable -n export\n"],
  [["-sanp", "echo"], "enable :\nenable -n export\n"],
  [["-sp", "export"], "enable :\n"],
  [["-snp", "echo"], "enable -n export\n"],
  [["-n"], "enable -n echo\nenable -n export\n"],
  [["-a"], "enable :\nenable -n echo\nenable -n export\nenable test\n"],
] as const) {
  test(`enable ${args.join(" ")} filters listings without changing state`, async () => {
    const disabled = new Set(["export", "echo"]);
    let stdout = "";
    let stderr = "";
    const context = { args: [...args], signal: new AbortController().signal,
      stdout: { write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    } as unknown as CommandContext;
    const result = await createEnableCommand({ builtins: new Set(["test", "export", "echo", ":"]), disabled }).execute(context);
    assert.equal(result.exitCode, 0);
    assert.equal(stdout, expected);
    assert.equal(stderr, "");
    assert.deepEqual([...disabled], ["export", "echo"]);
  });
}

test("enable -s still enables and disables ordinary named operands", async () => {
  const disabled = new Set<string>();
  const command = createEnableCommand({ builtins: new Set(["echo"]), disabled });
  const context = { signal: new AbortController().signal,
    stdout: { write() { assert.fail("named mutations must not print"); } },
    stderr: { write() { assert.fail("valid options and operands must not fail"); } },
  } as unknown as CommandContext;
  assert.equal((await command.execute({ ...context, args: ["-sn", "echo"] })).exitCode, 0);
  assert.deepEqual([...disabled], ["echo"]);
  assert.equal((await command.execute({ ...context, args: ["-s", "echo"] })).exitCode, 0);
  assert.deepEqual([...disabled], []);
});
