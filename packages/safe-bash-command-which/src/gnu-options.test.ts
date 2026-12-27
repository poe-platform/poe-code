import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createWhichCommand, type WhichLimits } from "./index.js";

async function run(args: string[], input = "", options: {
  env?: Record<string, string>;
  limits?: Partial<WhichLimits>;
  context?: Partial<CommandContext>;
} = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const directory of ["/bin", "/other", "/home/user/bin", "/home/username/bin"]) {
    await mkdirFusePath(fs, directory, { recursive: true });
    await writeFuseFile(fs, `${directory}/demo`, new Uint8Array(), { mode: 0o755 });
  }
  await writeFuseFile(fs, "/bin/other", new Uint8Array(), { mode: 0o755 });
  const values = createCommandArguments(args);
  let stdout = "";
  let stderr = "";
  const result = await createWhichCommand(options.limits ? { limits: options.limits } : {}).execute({
    command: "which", args: values.args, argumentValues: values, cwd: "/home/user",
    env: { PATH: "/bin:/other", HOME: "/home/user", ...options.env }, fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...options.context,
  });
  return { stdout, stderr, exitCode: result.exitCode };
}

// GNU which 2.21 option contract. BSD -a/-s, path spelling and miss status remain supported.
test("GNU --all and neighboring BSD searches", async () => {
  for (const flag of ["--all", "-a"]) {
    assert.deepEqual(await run([flag, "demo"]), { stdout: "/bin/demo\n/other/demo\n", stderr: "", exitCode: 0 });
  }
  assert.deepEqual(await run(["demo"]), { stdout: "/bin/demo\n", stderr: "", exitCode: 0 });
  assert.deepEqual(await run(["-s", "--all", "demo"]), { stdout: "", stderr: "", exitCode: 0 });
  assert.deepEqual(await run(["--all", "absent"]), { stdout: "", stderr: "", exitCode: 1 });
});

const definitions = "alias short='demo --flag'\nalias demo='demo --flag'\nhelper ()\n{\n    echo never-executed;\n}\n";
test("aliases resolve their command words and functions take precedence over PATH", async () => {
  for (const flag of ["-i", "--read-alias"]) {
    assert.deepEqual(await run([flag, "short"], definitions), {
      stdout: "alias short='demo --flag'\n\t/bin/demo\n", stderr: "", exitCode: 0,
    });
  }
  assert.deepEqual(await run(["--read-functions", "helper"], definitions), {
    stdout: "helper ()\n{\n    echo never-executed;\n}\n", stderr: "", exitCode: 0,
  });
  assert.deepEqual(await run(["-ai", "demo"], definitions), {
    stdout: "alias demo='demo --flag'\n\t/bin/demo\n\t/other/demo\n", stderr: "", exitCode: 0,
  });
  assert.deepEqual(await run(["-i", "--read-functions", "short"], "alias short='helper | demo'\n" + definitions), {
    stdout: "alias short='helper | demo'\n\thelper ()\n\t{\n\t    echo never-executed;\n\t}\n\t/bin/demo\n",
    stderr: "", exitCode: 0,
  });
});

test("alias chains discover commands after AND/OR operators in input order", async () => {
  const cases: [string, string[]][] = [
    ["demo && other", ["demo", "other"]],
    ["demo||other", ["demo", "other"]],
    ["demo --flag && other extra", ["demo", "other"]],
    ["demo&&other||demo", ["demo", "other", "demo"]],
    ["demo || other | demo", ["demo", "other", "demo"]],
    ["demo | other", ["demo", "other"]],
    ["demo & other", ["demo", "other"]],
    ["demo --flag", ["demo"]],
  ];
  for (const [value, commands] of cases) {
    const input = `alias short='${value}'\n`;
    const bytes = new TextEncoder().encode(input);
    for (const all of [false, true]) {
      for (const width of [1, 7, 65536]) {
        let reserved = 0;
        const result = await run([...(all ? ["--all"] : []), "--read-alias", "short"], "", { context: {
          stdin: { async *[Symbol.asyncIterator]() {
            for (let offset = 0; offset < bytes.length; offset += width) yield bytes.subarray(offset, offset + width);
          } },
          memoryBudget: { reserve(size) { reserved += size; return () => { reserved -= size; }; } },
        } });
        assert.equal(reserved, 0);
        assert.deepEqual(result, {
          stdout: input + commands.map(command => `\t/bin/${command}\n` + (all && command === "demo" ? "\t/other/demo\n" : "")).join(""),
          stderr: "", exitCode: all ? 1 : 0,
        }, `${value}, all=${all}, chunk width=${width}`);
      }
    }
  }
});

test("alias chains retain function lookup, relative paths, and probe limits", async () => {
  const input = "alias short='demo && helper || demo'\n";
  assert.deepEqual(await run(["-i", "--read-functions", "short"], input + definitions, { env: { PATH: "./bin" } }), {
    stdout: input + "\t./bin/demo\n\thelper ()\n\t{\n\t    echo never-executed;\n\t}\n\t./bin/demo\n",
    stderr: "", exitCode: 0,
  });
  assert.deepEqual(await run(["-i", "short"], "alias short='demo && other'\n", { limits: { maxProbes: 1 } }), {
    stdout: "alias short='demo && other'\n\t/bin/demo\n", stderr: "which: maxProbes limit exceeded\n", exitCode: 1,
  });
});

test("function formats, --all, and explicit paths", async () => {
  for (const header of ["demo ()", "declare -fx demo ()", "demo () {"]) {
    const body = header.endsWith("{") ? "    echo hello;\n}\n" : "{\n    echo hello;\n}\n";
    const output = (header.endsWith("{") ? "demo () {\n" : "demo ()\n") + body;
    assert.deepEqual(await run(["--read-functions", "demo"], header + "\n" + body), {
      stdout: output, stderr: "", exitCode: 0,
    });
    assert.deepEqual(await run(["--all", "--read-functions", "demo"], header + "\n" + body), {
      stdout: output + "/bin/demo\n/other/demo\n", stderr: "", exitCode: 0,
    });
    assert.deepEqual(await run(["--read-functions", "/bin/demo"], header + "\n" + body), {
      stdout: "/bin/demo\n", stderr: "", exitCode: 0,
    });
  }
});

test("skip controls override read controls in either order without reading stdin", async () => {
  for (const kind of ["alias", "functions"]) {
    for (const flags of [[`--read-${kind}`, `--skip-${kind}`], [`--skip-${kind}`, `--read-${kind}`]]) {
      assert.deepEqual(await run([...flags, "demo"], "", { context: {
        stdin: { [Symbol.asyncIterator]() { throw new Error("stdin must stay unread"); } },
      } }), { stdout: "/bin/demo\n", stderr: "", exitCode: 0 });
    }
  }
});

test("dot and tilde options use only virtual cwd and HOME", async () => {
  const cases: [string[], string, string][] = [
    [["--skip-dot"], "./bin:bin:/bin", "/bin/demo\n"],
    [["--show-dot"], "./bin:/bin", "./bin/demo\n"],
    [["--show-tilde"], "/home/user/bin:/bin", "~/bin/demo\n"],
    [["--show-tilde"], "~/bin:/bin", "~/bin/demo\n"],
    [["--skip-tilde"], "~/bin:/home/user/bin:/home/username/bin", "/home/username/bin/demo\n"],
    [["--skip-tilde", "--show-dot"], "./bin:/bin", "/bin/demo\n"],
    [["--show-dot", "--show-tilde"], "./bin:/bin", "./bin/demo\n"],
  ];
  for (const [flags, PATH, stdout] of cases) {
    assert.deepEqual(await run([...flags, "demo"], "", { env: { PATH } }), { stdout, stderr: "", exitCode: 0 });
  }
  assert.deepEqual(await run(["--show-tilde", "demo"], "", { env: { PATH: "/home/user/bin", EUID: "0" } }), {
    stdout: "/home/user/bin/demo\n", stderr: "", exitCode: 0,
  });
});

test("tty-only gates subsequent path controls but leaves --all active", async () => {
  for (const terminal of [false, true]) {
    const result = await run(["--tty-only", "--show-tilde", "--all", "demo"], "", {
      env: { PATH: "/home/user/bin:/bin" }, context: {
        shellPredicates: { terminal: fd => fd === 1 && terminal, variable: () => false, reference: () => false, option: () => false },
      },
    });
    assert.deepEqual(result, { stdout: `${terminal ? "~" : "/home/user"}/bin/demo\n/bin/demo\n`, stderr: "", exitCode: 0 });
  }
  assert.equal((await run(["--show-tilde", "--tty-only", "demo"], "", { env: { PATH: "/home/user/bin" } })).stdout, "~/bin/demo\n");
});

test("help and version succeed without operands or stdin", async () => {
  for (const flag of ["--help", "--version", "-v", "-V"]) {
    const result = await run([flag], "", { context: {
      stdin: { [Symbol.asyncIterator]() { throw new Error("stdin must stay unread"); } },
    } });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.includes(flag === "--help" ? "--read-functions" : "Safe Bash"));
  }
});

test("stdin and output quotas cover definitions, including split UTF-8", async () => {
  const input = "alias café='demo'\n";
  const bytes = new TextEncoder().encode(input);
  const context = { stdin: { async *[Symbol.asyncIterator]() { for (const byte of bytes) yield Uint8Array.of(byte); } } };
  assert.deepEqual(await run(["-i", "café"], "", { context, limits: { maxInputBytes: bytes.length } }), {
    stdout: input + "\t/bin/demo\n", stderr: "", exitCode: 0,
  });
  assert.deepEqual(await run(["-i", "café"], "", { context, limits: { maxInputBytes: bytes.length - 1 } }), {
    stdout: "", stderr: "which: maxInputBytes limit exceeded\n", exitCode: 1,
  });
  assert.deepEqual(await run(["-i", "café"], input, { limits: { maxOutputBytes: bytes.length - 1 } }), {
    stdout: "", stderr: "which: maxOutputBytes limit exceeded\n", exitCode: 1,
  });
});

test("alias input is not executed and cancellation preserves its reason", async () => {
  assert.deepEqual(await run(["-i", "short"], "alias short='$(touch /owned)'\n"), {
    stdout: "alias short='$(touch /owned)'\n", stderr: "", exitCode: 0,
  });
  const controller = new AbortController();
  const reason = new Error("stop input");
  await assert.rejects(run(["-i", "short"], "", { context: {
    signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() { controller.abort(reason); yield new Uint8Array(); } },
  } }), error => error === reason);
});

test("tilde expansion respects the actual lookup byte limit", async () => {
  assert.deepEqual(await run(["--show-tilde", "demo"], "", {
    env: { HOME: "/bin", PATH: "~" }, limits: { maxPathBytes: 10 },
  }), { stdout: "~/demo\n", stderr: "", exitCode: 0 });
});

test("input budgets and retained memory are enforced and released on success and failure", async () => {
  for (const fail of [false, true]) {
    let reserved = 0;
    let checked = 0;
    const reason = new Error("host input budget");
    const execution = run(["-i", "short"], "", { context: {
      stdin: { async *[Symbol.asyncIterator]() {
        yield new TextEncoder().encode("alias short='");
        yield new TextEncoder().encode("demo'\n");
      } },
      inputBudget: { maxBytes: fail ? 13 : Infinity, check(bytes) {
        checked = bytes;
        if (fail && bytes > 13) throw reason;
      } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    } });
    if (fail) await assert.rejects(execution, error => error === reason);
    else assert.equal((await execution).exitCode, 0);
    assert.equal(checked, 19);
    assert.equal(reserved, 0);
  }
});

test("definitions share quiet mode, probe limits, NUL rejection, and -- handling", async () => {
  assert.deepEqual(await run(["-si", "short"], definitions), { stdout: "", stderr: "", exitCode: 0 });
  assert.deepEqual(await run(["-ai", "short"], definitions, { limits: { maxProbes: 1 } }), {
    stdout: "alias short='demo --flag'\n\t/bin/demo\n", stderr: "which: maxProbes limit exceeded\n", exitCode: 1,
  });
  assert.deepEqual(await run(["-i", "short"], "alias short='demo\0'\n"), {
    stdout: "", stderr: "which: invalid input: NUL byte\n", exitCode: 1,
  });
  assert.deepEqual(await run(["--", "--help"]), { stdout: "", stderr: "", exitCode: 1 });
});
