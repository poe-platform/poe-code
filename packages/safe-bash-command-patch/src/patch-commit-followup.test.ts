import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "safe-bash-contracts";
import { contents, filesystem, replacement, run } from "./helpers.test.js";

for (const method of ["lookup", "getattr", "open"] as const) {
  test(`followup ${method} failure between publications reports the committed prefix`, async () => {
    const backing = await filesystem({ first: "old\n", second: "old\n", third: "old\n" });
    const writes: string[] = [];
    const core = backing.fuse!;
    const work = await core.lookup(core.root, new TextEncoder().encode("work"));
    const second = await core.lookup(work.ino, new TextEncoder().encode("second"));
    const fuse = new Proxy(core, {
      get(target, key) {
        if (key === method) return async (...args: unknown[]) => {
          if (writes.length && (method === "lookup" ? new TextDecoder().decode(args[1] as Uint8Array) === "second" : args[0] === second.ino))
            throw new FsError("EIO");
          return Reflect.apply(target[method], target, args);
        };
        if (key === "publish") return async (...args: Parameters<NonNullable<typeof core.publish>>) => {
          writes.push(`/work/${new TextDecoder().decode(args[1])}`);
          return target.publish!(...args);
        };
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const result = await run("patch", [], { fs: backing, fuse, input: ["first", "second", "third"].map(name => replacement.replaceAll("target", name)).join("") });
    await core.forget(second.ino, 1); await core.forget(work.ino, 1);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /1\/3 files committed; failing operation may have side effects; path \/work\/second:.*EIO/u);
    assert.deepEqual(writes, ["/work/first"]);
    assert.equal(await contents(backing, "first"), "new\n");
    assert.equal(await contents(backing, "second"), "old\n");
    assert.equal(await contents(backing, "third"), "old\n");
  });
}
