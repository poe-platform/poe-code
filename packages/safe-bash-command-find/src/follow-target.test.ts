import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function run(fs: CommandContext["fs"], args: string[], options: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args, cwd: "/", env: {}, fs, stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...options,
  });
  return { ...result, stdout, stderr };
}

// GNU findutils 4.9.0, Symbolic Links: when a target cannot be examined,
// -H and -L use the link's own properties, including its size.
for (const code of ["EACCES", "EPERM", "ENOENT", "ENOTDIR"] as const) {
  for (const [follow, root] of [["-H", "/tree/link"], ["-L", "/tree/link"], ["-L", "/tree"]] as const) {
    test(`find ${follow} ${root} retains link metadata after target ${code}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await mkdirFusePath(fs, "/tree");
      await mkdirFusePath(fs, "/target/child", { recursive: true });
      await symlinkFusePath(fs, "/target", "/tree/link");
      const lookup = fs.lookup.bind(fs);
      let attempts = 0, acquired = 0, released = 0, live = 0;
      t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
        if (new TextDecoder().decode(args[1]) === "target") {
          attempts++;
          throw new FsError(code);
        }
        const entry = await lookup(...args);
        acquired++;
        return entry;
      });
      const forget = fs.forget.bind(fs);
      t.mock.method(fs, "forget", async (...args: Parameters<typeof forget>) => {
        released += args[1];
        return forget(...args);
      });
      const opendir = t.mock.method(fs, "opendir");
      assert.deepEqual(await run(fs, [follow, root, "-type", "l", "-size", "7c", "-printf", "%p %y %s\\n"], {
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
      }), { exitCode: 0, stdout: "/tree/link l 7\n", stderr: "" });
      assert.equal(attempts, 1, "no retry of the denied target");
      assert.equal(opendir.mock.callCount(), root === "/tree" ? 1 : 0, "never traverse the denied target");
      assert.equal(released, acquired, "release every acquired lookup");
      assert.equal(live, 0);
    });
  }
}

for (const follow of ["-H", "-L"]) {
  test(`find ${follow} uses successfully dereferenced target metadata`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/target", new Uint8Array(31));
    await symlinkFusePath(fs, "/target", "/link");
    assert.deepEqual(await run(fs, [follow, "/link", "-type", "f", "-size", "31c", "-printf", "%y %s\\n"]), {
      exitCode: 0, stdout: "f 31\n", stderr: "",
    });
  });
}

for (const code of ["EACCES", "ENOENT"] as const) {
  test(`find propagates cancellation during dereference with ${code} reason`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await symlinkFusePath(fs, "/target", "/link");
    const controller = new AbortController();
    const reason = new FsError(code);
    const lookup = fs.lookup.bind(fs);
    let attempts = 0, acquired = 0, released = 0;
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      if (new TextDecoder().decode(args[1]) === "target") {
        attempts++;
        controller.abort(reason);
        throw reason;
      }
      const entry = await lookup(...args);
      acquired++;
      return entry;
    });
    const forget = fs.forget.bind(fs);
    t.mock.method(fs, "forget", async (...args: Parameters<typeof forget>) => {
      released += args[1];
      return forget(...args);
    });
    await assert.rejects(run(fs, ["-L", "/link", "-type", "l", "-print"], {
      signal: controller.signal,
      stdout: { async write() { assert.fail("no output after cancellation"); } },
      stderr: { async write() { assert.fail("no diagnostic for cancellation"); } },
    }), error => error === reason);
    assert.equal(attempts, 1);
    assert.equal(released, acquired);
  });
}

for (const code of ["ELOOP", "EIO"] as const) {
  test(`find preserves target ${code} diagnostics`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await symlinkFusePath(fs, "/target", "/link");
    const lookup = fs.lookup.bind(fs);
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      if (new TextDecoder().decode(args[1]) === "target") throw new FsError(code);
      return lookup(...args);
    });
    const result = await run(fs, ["-L", "/link", "-type", "l"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(code), result.stderr);
  });
}
