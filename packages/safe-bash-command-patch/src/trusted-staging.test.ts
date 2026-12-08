import assert from "node:assert/strict";
import test from "node:test";
import { contents, filesystem, replacement, run } from "./helpers.test.js";

for (const failure of ["none", "write", "cancel", "publish", "destination"] as const) {
  test(`private conditional publication streams bounded chunks and cleans ownership: ${failure}`, async t => {
    const old = "a".repeat(40000), next = "b".repeat(40000);
    const fs = await filesystem({ target: `${old}\n` });
    await fs.chmod("/work/target", 0o640);
    const core = fs.fuse!, publish = core.publish!.bind(core);
    const controller = new AbortController(), reason = new Error("publication stopped");
    let writes = 0, closed = false;
    t.mock.method(core as Required<typeof core>, "publish", async (...args: Parameters<typeof publish>) => {
      assert.ok(args[3].expected, "publication retains the destination revision");
      assert.equal(args[3].mode, 0o640);
      const source = args[2];
      args[2] = { async *[Symbol.asyncIterator]() {
        try {
          for await (const chunk of source) {
            assert.ok(chunk.length <= 16384);
            if (++writes === 2) {
              if (failure === "write") throw reason;
              if (failure === "cancel") { controller.abort(reason); throw reason; }
            }
            yield chunk;
          }
          if (failure === "publish") throw reason;
          if (failure === "destination") await fs.writeFile("/work/target", new TextEncoder().encode("concurrent\n"));
        } finally { closed = true; }
      } };
      return publish(...args);
    });
    const result = run("patch", [], { fs, signal: controller.signal,
      input: `--- target\n+++ target\n@@ -1 +1 @@\n-${old}\n+${next}\n` });
    if (failure === "cancel") await assert.rejects(result, error => error === reason);
    else {
      const output = await result;
      assert.equal(output.exitCode, failure === "none" ? 0 : 2, output.stderr);
    }
    assert.ok(writes >= 2); assert.equal(closed, true);
    assert.equal(await contents(fs, "target"), `${failure === "none" ? next : failure === "destination" ? "concurrent" : old}\n`);
    assert.equal((await fs.stat("/work/target")).mode & 0o777, 0o640);
    assert.deepEqual((await fs.readdir("/work")).map(entry => entry.name), ["target"]);
  });
}

test("patch refuses unavailable atomic publication before creating output", async () => {
  const fs = await filesystem({ target: "old\n" }), core = fs.fuse!;
  const fuse = new Proxy(core, { get(target, key) { return key === "publish" ? undefined : Reflect.get(target, key, target); } });
  const result = await run("patch", [], { fs, fuse, input: replacement });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /filesystem does not support conditional patch publication/u);
  assert.equal(await contents(fs, "target"), "old\n");
  assert.deepEqual((await fs.readdir("/work")).map(entry => entry.name), ["target"]);
});

test("patch refuses unavailable destination revisions before publication", async t => {
  const fs = await filesystem({ target: "old\n" }), core = fs.fuse!;
  const lookup = core.lookup.bind(core), getattr = core.getattr.bind(core);
  t.mock.method(core, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, revision: undefined } };
  });
  t.mock.method(core, "getattr", async (...args: Parameters<typeof getattr>) => ({ ...await getattr(...args), revision: undefined }));
  const publish = t.mock.method(core as Required<typeof core>, "publish", async () => assert.fail("unconditional publication"));
  const result = await run("patch", [], { fs, input: replacement });
  assert.equal(result.exitCode, 2);
  assert.equal(publish.mock.callCount(), 0);
  assert.equal(await contents(fs, "target"), "old\n");
});

test("patch publication retains its parent when the pathname is replaced", async t => {
  const fs = await filesystem({ "dir/target": "old\n" }), core = fs.fuse!, publish = core.publish!.bind(core);
  let swapped = false;
  t.mock.method(core as Required<typeof core>, "publish", async (...args: Parameters<typeof publish>) => {
    if (!swapped) {
      swapped = true;
      await fs.rename("/work/dir", "/work/retained");
      await fs.mkdir("/work/dir");
      await fs.writeFile("/work/dir/target", new TextEncoder().encode("sentinel\n"));
    }
    return publish(...args);
  });
  const result = await run("patch", ["-p0"], { fs, input: replacement.replaceAll("target", "dir/target") });
  assert.equal(result.exitCode, 2, result.stderr);
  assert.equal(await contents(fs, "retained/target"), "old\n");
  assert.equal(await contents(fs, "dir/target"), "sentinel\n");
});
