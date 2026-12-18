import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createLsCommand, type LsCommandsOptions } from "./index.js";

async function run(fs: FuseFileSystem, args: readonly string[], configuration: LsCommandsOptions = {}, signal = new AbortController().signal) {
  let stdout = "", stderr = "";
  const result = await createLsCommand(configuration).execute({
    command: "ls", args: [...args, "/d"], fs, cwd: "/", env: { TZ: "UTC", LC_ALL: "C" },
    stdin: toByteSource(""), signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test("ls distinguishes explicit name sorting from default timestamp sorting", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  let seconds = 1;
  const now = context.mock.method(Date, "now", () => seconds * 1000);
  for (const name of ["a", "z"]) {
    await writeFuseFile(fs, `/d/${name}`, new Uint8Array());
    await setattrFusePath(fs, `/d/${name}`, { atimeNs: BigInt(seconds) * 1000000000n, mtimeNs: BigInt(3 - seconds) * 1000000000n });
    seconds++;
  }
  now.mock.restore();

  // GNU coreutils 9.7 added --sort=name. An explicit sort takes precedence
  // over the implicit access/change-time sort, regardless of option order.
  for (const time of ["-u", "--time=access", "-c", "--time=ctime"]) {
    for (const args of [[time, "--sort=name"], ["--sort=name", time]]) {
      await context.test(args.join(" "), async () => {
        assert.deepEqual(await run(fs, args), { exitCode: 0, stdout: "a\nz\n", stderr: "" });
      });
    }
    await context.test(`${time} alone sorts by time`, async () => {
      assert.deepEqual(await run(fs, [time]), { exitCode: 0, stdout: "z\na\n", stderr: "" });
    });
  }
  for (const [args, stdout] of [
    [["-lu", "--time-style=+%s"], "total 0\n-rw-rw-rw- 1 0 0 0 1 a\n-rw-rw-rw- 1 0 0 0 2 z\n"],
    [["-ut"], "z\na\n"],
    [["-ut", "--sort=name"], "a\nz\n"],
    [["--sort=name", "-ut"], "z\na\n"],
    [["--sort=time", "--sort=name", "-c"], "a\nz\n"],
    [["--sort=name", "--sort=time", "-c"], "z\na\n"],
  ] as const) {
    await context.test(args.join(" "), async () => {
      assert.deepEqual(await run(fs, args), { exitCode: 0, stdout, stderr: "" });
    });
  }

  await context.test("explicit name sorting avoids child metadata reads", async () => {
    const lookup = context.mock.method(fs, "lookup");
    const getattr = context.mock.method(fs, "getattr");
    const expected = await run(fs, []);
    const baselineStats = getattr.mock.callCount();
    assert.deepEqual(await run(fs, ["-u", "--sort=name"]), expected);
    assert.equal(getattr.mock.callCount(), baselineStats * 2);
    assert.ok(lookup.mock.calls.every(call => !["a", "z"].includes(new TextDecoder().decode(call.arguments[1]))));
  });
  await context.test("explicit name sorting retains directory limits", async () => {
    const result = await run(fs, ["-u", "--sort=name"], { limits: { maxDirectoryEntries: 1 } });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("EFBIG"), result.stderr);
  });
  await context.test("explicit name sorting retains cancellation", async () => {
    const controller = new AbortController();
    const reason = new Error("stop listing");
    controller.abort(reason);
    await assert.rejects(run(fs, ["-u", "--sort=name"], {}, controller.signal), error => error === reason);
  });
});
