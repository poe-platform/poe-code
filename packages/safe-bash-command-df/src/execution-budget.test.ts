import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, type CommandContext } from "safe-bash-contracts";
import { createDfCommand, type DfCommandsOptions, type DfMountEntry } from "./index.js";

const root = { source: "root", target: "/", fstype: "vfs", totalBytes: 8192, totalInodes: 10 };

async function execute(args: readonly string[], options: DfCommandsOptions, checkBudget?: CommandContext["checkBudget"]) {
  let stdout = "", stderr = "";
  const context: CommandContext = {
    command: "df", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: createBytePipe().readable,
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    signal: new AbortController().signal,
    ...(checkBudget ? { checkBudget } : {}),
  };
  try {
    const result = await createDfCommand(options).execute(context);
    return { ...result, stdout, stderr };
  } catch (error) {
    assert.equal(stdout, "", "budget refusal must precede stdout");
    assert.equal(stderr, "", "budget refusal must not become a command diagnostic");
    throw error;
  }
}

for (const reason of [new Error("execution denied"), { denied: true }, "execution denied"]) {
  test(`df preserves an initial budget refusal (${typeof reason}) before reading arguments or mounts`, async () => {
    let accesses = 0;
    const args = new Proxy<string[]>([], { get(target, key, receiver) { accesses++; return Reflect.get(target, key, receiver); } });
    const mounts = new Proxy([root], { get(target, key, receiver) { accesses++; return Reflect.get(target, key, receiver); } });
    await assert.rejects(execute(args, { mounts }, () => { throw reason; }), error => error === reason);
    assert.equal(accesses, 0);
  });
}

test("df checks the owning budget while reading a growing argument list", async () => {
  let readsSinceCheck = 0, checks = 0;
  const args = new Proxy(Array<string>(128).fill("-h"), {
    get(target, key, receiver) {
      if (typeof key === "string" && Number.isInteger(Number(key))) {
        assert.ok(++readsSinceCheck <= 8, "argument parsing must remain interruptible");
      }
      return Reflect.get(target, key, receiver);
    },
  });
  assert.equal((await execute(args, { mounts: [root] }, () => { readsSinceCheck = 0; checks++; })).exitCode, 0);
  assert.ok(checks >= 128);
});

for (const args of [[], ["-a"], ["/mount-127", "/mount-126"], ["--total", "-t", "vfs"]]) {
  test(`df bounds mount work between budget checkpoints: ${JSON.stringify(args)}`, async () => {
    let readsSinceCheck = 0;
    const mounts: DfMountEntry[] = Array.from({ length: 128 }, (_, index) => new Proxy({
      ...root, source: `disk-${index}`, target: `/mount-${index}`,
    }, {
      get(target, key, receiver) {
        assert.ok(++readsSinceCheck <= 32, "mount selection and row construction must remain interruptible");
        return Reflect.get(target, key, receiver);
      },
    }));
    assert.equal((await execute(args, { mounts }, () => { readsSinceCheck = 0; })).exitCode, 0);
  });
}

for (const maxArgumentBytes of [Infinity, 4096]) {
  test(`df checks character scans with argument limit ${maxArgumentBytes}`, async (t) => {
    let charactersSinceCheck = 0;
    const codePointAt = String.prototype.codePointAt;
    t.mock.method(String.prototype, "codePointAt", function (this: string, index: number) {
      assert.ok(++charactersSinceCheck <= 32, "argument accounting and display width calculation must remain interruptible");
      return codePointAt.call(this, index);
    });
    assert.equal((await execute(["-x", "t".repeat(128)], {
      mounts: [{ ...root, source: "界".repeat(128) }],
      limits: { maxArgumentBytes },
    }, () => {
      charactersSinceCheck = 0;
    })).exitCode, 0);
  });
}

test("df checks each growing short-option cluster", async () => {
  let shortChecks = 0, longChecks = 0;
  const options = { mounts: [root] };
  const expected = await execute(["-h"], options, () => { shortChecks++; });
  assert.deepEqual(await execute(["-" + "h".repeat(128)], options, () => { longChecks++; }), expected);
  assert.ok(longChecks - shortChecks >= 127);
});

for (const args of [[], ["-" + "h".repeat(64)], ["--output=source,target", "/"], ["--total", "-a"]]) {
  test(`df preserves successful output and stops at every budget refusal: ${JSON.stringify(args)}`, async () => {
    for (const options of [{}, { mounts: [root, { ...root, source: "nested", target: "/nested" }] }]) {
      const expected = await execute(args, options);
      let checks = 0;
      assert.deepEqual(await execute(args, options, () => { checks++; }), expected);
      assert.ok(checks > 1, "work must have checkpoints beyond command admission");
      const reason = new Error("budget exhausted");
      for (let refuseAt = 1; refuseAt <= checks; refuseAt++) {
        let calls = 0;
        await assert.rejects(execute(args, options, () => {
          if (++calls === refuseAt) throw reason;
        }), error => error === reason);
        assert.equal(calls, refuseAt, "no checkpoints may run after refusal");
      }
    }
  });
}
