import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { type CommandContext } from "safe-bash-contracts";
import { createPagerCommand } from "./index.js";

function fixture(t: TestContext, name: "less" | "more", args: string[]) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const controller = new AbortController();
  const output: Uint8Array[] = [];
  let live = 0;
  const context: CommandContext = {
    command: name, args, cwd: "/", env: {}, fs, signal: controller.signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { output.push(bytes.slice()); } },
    stderr: { async write() { assert.fail("Unexpected diagnostic"); } },
    memoryBudget: { reserve(bytes) {
      assert.ok(bytes > 0 && live + bytes <= 64, "admit only the small owned input and formatting scratch");
      live += bytes;
      let released = false;
      return () => {
        assert.equal(released, false);
        released = true;
        live -= bytes;
      };
    } },
  };
  return { context, controller, output, get live() { return live; } };
}

for (const name of ["less", "more"] as const) {
  for (const args of [[], ["-N"]]) {
    for (const input of ["a\nb\n", "é\n🙂\n"]) {
      test(`${name} ${args.join(" ")} preserves reused two-byte stdin chunks: ${JSON.stringify(input)}`, async t => {
        const f = fixture(t, name, args);
        const bytes = new TextEncoder().encode(input);
        const borrowed = new Uint8Array(2);
        const stdin = (async function* () {
          for (let offset = 0; offset < bytes.length; offset += borrowed.length) {
            const next = bytes.subarray(offset, offset + borrowed.length);
            borrowed.set(next);
            yield borrowed.subarray(0, next.length);
          }
          borrowed.fill(0);
        })();
        assert.deepEqual(await createPagerCommand(name).execute({ ...f.context, stdin }), { exitCode: 0 });
        assert.equal(Buffer.concat(f.output).toString(), args.length
          ? input === "a\nb\n" ? "     1  a\n     2  b\n" : "     1  é\n     2  🙂\n"
          : input);
        assert.equal(f.live, 0);
      });
    }

    for (const during of ["read", "write"] as const) {
      test(`${name} ${args.join(" ")} closes reused stdin on ${during} cancellation`, async t => {
        const f = fixture(t, name, args);
        const reason = new Error("borrowed input cancelled");
        const borrowed = new Uint8Array(2);
        let reads = 0;
        let closed = false;
        const stdin = (async function* () {
          try {
            borrowed.set([97, 10]);
            reads++;
            yield borrowed;
            if (during === "read") f.controller.abort(reason);
            borrowed.set([98, 10]);
            reads++;
            yield borrowed;
          } finally {
            borrowed.fill(0);
            closed = true;
          }
        })();
        if (during === "write") f.context.stdout.write = async bytes => {
          f.output.push(bytes.slice());
          f.controller.abort(reason);
        };
        await assert.rejects(async () => createPagerCommand(name).execute({ ...f.context, stdin }), error => error === reason);
        assert.equal(closed, true);
        assert.equal(f.live, 0);
        assert.equal(Buffer.concat(f.output).toString(), args.length
          ? during === "write" ? "     1  " : ""
          : "a\n");
        if (during === "write" && !args.length) assert.equal(reads, 1);
      });
    }
  }

  test(`${name} copies small views without retaining their producer's backing buffer`, async t => {
    const f = fixture(t, name, ["-s"]);
    const backing = new Uint8Array(4096);
    const borrowed = backing.subarray(2000, 2002);
    const stdin = (async function* () {
      borrowed.set([97, 10]);
      yield borrowed;
      assert.ok(f.live >= borrowed.length, "own and admit each chunk before advancing stdin");
      backing.fill(0);
      borrowed.set([98, 10]);
      yield borrowed;
      backing.fill(0);
    })();
    f.context.stdout.write = async bytes => {
      assert.notEqual(bytes.buffer, backing.buffer);
      assert.ok(bytes.buffer.byteLength <= 64);
      assert.ok(f.live >= 4, "keep the owned input admitted through output");
      f.output.push(bytes.slice());
    };
    assert.deepEqual(await createPagerCommand(name).execute({ ...f.context, stdin }), { exitCode: 0 });
    assert.equal(Buffer.concat(f.output).toString(), "a\nb\n");
    assert.equal(f.live, 0);
  });
}
