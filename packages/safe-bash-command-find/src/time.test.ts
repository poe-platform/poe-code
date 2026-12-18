import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import type { FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { createFindCommand } from "./index.js";

async function run(fs: FuseFileSystem, args: string[], options: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args, cwd: "/", env: {}, fs: fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...options,
  });
  return { ...result, stdout, stderr };
}

for (const outcome of ["success", "invalid", "work", "abort"] as const) {
  test(`find releases long decimal admission after ${outcome}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/keep", new Uint8Array());
    const lookup = context.mock.method(fs, "lookup");
    const abort = new AbortController();
    const reason = new Error("stop parsing time");
    let held = 0, checks = 0;
    const timer = outcome === "abort" ? setImmediate(() => abort.abort(reason)) : undefined;
    try {
      const result = run(fs, ["/keep", "-delete", "-mtime", `-${outcome === "invalid" ? "x" : "0"}.5${"0".repeat(4096)}`], {
        signal: abort.signal,
        checkBudget() { if (++checks === 100 && outcome === "work") throw reason; },
        memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
      });
      if (outcome === "work" || outcome === "abort") await assert.rejects(result, error => error === reason);
      else assert.deepEqual(await result, outcome === "success"
        ? { exitCode: 0, stdout: "", stderr: "" }
        : { exitCode: 2, stdout: "", stderr: `find: invalid time '-x.5${"0".repeat(4096)}'\n` });
    } finally { if (timer) clearImmediate(timer); }
    assert.equal(held, 0);
    if (outcome !== "success") {
      assert.equal(lookup.mock.callCount(), 0);
      assert.ok(await statFusePath(fs, "/keep"));
    }
  });
}

for (const [predicate, field] of [["-mtime", "mtimeNs"], ["-atime", "atimeNs"], ["-ctime", "ctimeNs"]] as const) {
  for (const [operand, expected] of [
    ["0", ["zero", "below-one"]], ["1", ["one", "below-two"]],
    ["+1", ["above-two"]], ["-1", ["future", "zero", "below-one", "one"]],
    ["+0", ["below-two", "two", "above-two"]], ["-0", ["future", "zero"]],
  ] as const) {
    test(`find ${predicate} ${operand} uses the selected timestamp and day boundaries`, async context => {
      const now = 1_700_000_000_000;
      const day = 86_400_000;
      context.mock.method(Date, "now", () => now);
      const ages = { future: -1, zero: 0, "below-one": day - 1, one: day, "below-two": day * 2 - 1, two: day * 2, "above-two": day * 2 + 1 };
      const fs = createMemoryFuseFileSystem();
      for (const name of Object.keys(ages)) await writeFuseFile(fs, `/${name}`, new Uint8Array());
      const core = fs, lookup = core.lookup.bind(core);
      context.mock.method(core, "lookup", async (...args: Parameters<typeof core.lookup>) => {
        const entry = await lookup(...args);
        const name = new TextDecoder().decode(args[1]) as keyof typeof ages;
        return { ...entry, attr: { ...entry.attr, mtimeNs: 0n, [field]: BigInt(now - ages[name]) * 1_000_000n } };
      });
      assert.deepEqual(await run(fs, [...Object.keys(ages), predicate, operand]),
        { exitCode: 0, stdout: expected.map(name => `${name}\n`).join(""), stderr: "" });
    });
  }

}

for (const [predicate, field, unit] of [
  ["-mtime", "mtimeNs", 86_400_000_000_000n], ["-atime", "atimeNs", 86_400_000_000_000n],
  ["-ctime", "ctimeNs", 86_400_000_000_000n], ["-mmin", "mtimeNs", 60_000_000_000n],
  ["-amin", "atimeNs", 60_000_000_000n], ["-cmin", "ctimeNs", 60_000_000_000n],
] as const) {
  for (const [operand, amount] of [
    ["0", 0n], ["1", unit], [".5", unit / 2n], ["1.5", unit * 3n / 2n],
    ["100000000.5", unit * 100000000n + unit / 2n], ["0.000000001", unit / 1_000_000_000n],
    ["1.", unit], ["000.5000", unit / 2n],
  ] as const) {
    test(`find ${predicate} preserves exact boundaries for ${operand}`, async context => {
      const now = 1_700_000_000_000;
      context.mock.method(Date, "now", () => now);
      const nowNs = BigInt(now) * 1_000_000n;
      const days = predicate.endsWith("time");
      const boundary = nowNs - amount - (days ? unit : 0n);
      const recent = nowNs - amount - (days ? 1_000_000_000n : 0n);
      const stamps = {
        below: boundary - 1n, exact: boundary, above: boundary + 1n,
        "upper-below": boundary + unit - 1n, upper: boundary + unit, "upper-above": boundary + unit + 1n,
        "recent-below": recent - 1n, recent, "recent-above": recent + 1n, now: nowNs,
      };
      const fs = createMemoryFuseFileSystem();
      for (const name of Object.keys(stamps)) await writeFuseFile(fs, `/${name}`, new Uint8Array());
      const lookup = fs.lookup.bind(fs);
      context.mock.method(fs, "lookup", async (...args: Parameters<typeof fs.lookup>) => {
        const entry = await lookup(...args);
        const name = new TextDecoder().decode(args[1]) as keyof typeof stamps;
        return { ...entry, attr: { ...entry.attr, atimeNs: 0n, ctimeNs: 0n, mtimeNs: 0n, [field]: stamps[name] } };
      });
      for (const [sign, names, expected] of [
        ["", ["below", "exact", "above", "upper-below", "upper", "upper-above"], "above\nupper-below\nupper\n"],
        ["+", ["below", "exact", "above"], "below\n"],
        ["-", ["recent-below", "recent", "recent-above"], "recent-above\n"],
      ] as const) {
        assert.deepEqual(await run(fs, [...names, predicate, sign + operand]),
          { exitCode: 0, stdout: expected, stderr: "" });
      }
      assert.deepEqual(await run(fs, ["now", predicate, "-0.5"]),
        { exitCode: 0, stdout: "now\n", stderr: "" });
    });
  }

  test(`find ${predicate} retains sub-nanosecond decimal boundaries`, async context => {
    const now = 1_700_000_000_000;
    context.mock.method(Date, "now", () => now);
    const origin = BigInt(now) * 1_000_000n - (predicate.endsWith("time") ? unit : 0n);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new Uint8Array());
    const lookup = fs.lookup.bind(fs);
    let stamp = origin - unit / 2n;
    context.mock.method(fs, "lookup", async (...args: Parameters<typeof fs.lookup>) => {
      const entry = await lookup(...args);
      return { ...entry, attr: { ...entry.attr, [field]: stamp } };
    });
    // These decimals straddle 0.5 by much less than one nanosecond.
    assert.deepEqual(await run(fs, ["file", predicate, "0.50000000000000000001"]),
      { exitCode: 0, stdout: "file\n", stderr: "" });
    assert.deepEqual(await run(fs, ["file", predicate, "0.49999999999999999999"]),
      { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await run(fs, ["file", predicate, "+0.49999999999999999999"]),
      { exitCode: 0, stdout: "file\n", stderr: "" });
    stamp += unit;
    assert.deepEqual(await run(fs, ["file", predicate, "0.50000000000000000001"]),
      { exitCode: 0, stdout: "", stderr: "" });
  });

  for (const operand of [undefined, "", "x", ".", "+.", "-.", "1.2.3", "--1", "++1", "1e2", "NaN", "Infinity", " 0.5", "0.5 ", "9007199254740991", "9007199254740991.5"]) {
    test(`find ${predicate} rejects ${JSON.stringify(operand)} before deleting`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/keep", new Uint8Array());
      const result = await run(fs, ["keep", "-delete", predicate, ...(operand === undefined ? [] : [operand])]);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /requires an argument|invalid.*(time|number)/u);
      assert.ok(await statFusePath(fs, "/keep", { followFinal: false }));
    });
  }
}
