import assert from "node:assert/strict";
import { test } from "node:test";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import type { ValueAllocation } from "safe-bash-contracts/value";
import { compilePattern, compilePatternBoundaries, matchesPattern } from "./shell/pattern.js";
import type { StringWork } from "./shell/string-operations.js";

function ledger(limit = Infinity, denyAt = Infinity) {
  let live = 0, peak = 0, calls = 0;
  let denied = false;
  const failure = new Error("memory denied");
  const allocation: ValueAllocation = {
    assertOpen() {},
    reserve(bytes, slots) {
      assert.equal(slots, 0);
      calls++;
      if (calls === denyAt || live + bytes > limit) {
        denied = true;
        throw failure;
      }
      live += bytes;
      peak = Math.max(peak, live);
      let released = false;
      return {
        commit() {},
        release() {
          assert.equal(released, false, "reservation released twice");
          released = true;
          live -= bytes;
        },
      };
    },
  };
  return { allocation, failure, get live() { return live; }, get peak() { return peak; }, get calls() { return calls; }, get denied() { return denied; } };
}

function workFor(memory: ReturnType<typeof ledger>, signal = new AbortController().signal): StringWork {
  return { allocation: memory.allocation, signal, remaining: 1_000_000, steps: 0, exhausted() { throw new Error("work exhausted"); } };
}

const modes = ["match", "compiled", "boundaries"] as const;
type Mode = typeof modes[number];
async function prepare(mode: Mode, pattern: string, work: StringWork) {
  if (mode === "compiled") return await compilePattern(pattern, work, false, true);
  if (mode === "boundaries") return await compilePatternBoundaries(pattern, work, false, true);
  return (value: string) => matchesPattern(pattern, value, work, false, true);
}

for (const mode of modes) {
  test(`${mode} rejects exhausted token allowance before extglob input allocation`, async t => {
    const memory = ledger(384);
    const work = workFor(memory);
    const run = await prepare(mode, "@(a)", work);
    const value = "a".repeat(256);
    const nativeFrom = Array.from;
    t.mock.method(Array, "from", ((input: Iterable<unknown>) => {
      assert.notEqual(input, value, "character table allocated before admission");
      return nativeFrom(input);
    }) as typeof Array.from);
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct() { assert.fail("reachability row allocated before admission"); },
    }));
    t.mock.method(globalThis, "Float64Array", new Proxy(Float64Array, {
      construct() { assert.fail("boundary table allocated before admission"); },
    }));
    await assert.rejects(async () => run(value), error => error === memory.failure);
    assert.equal(memory.live, mode === "match" ? 0 : 384);
  });
}

for (const pattern of ["@(a)", "+(a|aa)", "!(a)"]) {
  for (const mode of modes) {
    test(`${mode} ${pattern} admits live storage and releases evaluation scratch`, async () => {
      const peaks: number[] = [];
      for (const length of [16, 32]) {
        const memory = ledger();
        const run = await prepare(mode, pattern, workFor(memory));
        const baseline = memory.live;
        const value = "a".repeat(length);
        const result = await run(value);
        if (result instanceof Float64Array) {
          const expected = Array.from({ length: length + 1 }, (_, start) => pattern === "@(a)" ? start < length ? start + 1 : -1 : pattern === "+(a|aa)" ? start < length ? length : -1 : start === length - 1 ? start : length);
          assert.deepEqual([...result], expected);
          assert.equal(memory.live, baseline + 64 + result.byteLength, "only compiled tokens and returned boundaries remain owned by the scope");
        } else {
          assert.equal(result, pattern !== "@(a)");
          assert.equal(memory.live, baseline);
        }
        assert.ok(memory.peak > baseline + length * 8, "character and row storage must be admitted");
        if (pattern === "+(a|aa)" || mode === "boundaries") {
          assert.ok(memory.peak >= 128 + pattern.length * 64 + 64 + length * 48 + (length + 1) ** 2,
            "memoized rows remain reserved while later positions are evaluated");
        }
        peaks.push(memory.peak - baseline);
        const bounded = ledger(memory.peak);
        const rerun = await prepare(mode, pattern, workFor(bounded));
        assert.deepEqual(await rerun(value), result, "peak live allowance suffices despite repeated allocations");
      }
      assert.ok(peaks[1]! > peaks[0]!);
      assert.ok(peaks[1]! < peaks[0]! * 4, "doubling input stays within quadratic growth including fixed overhead");
    });

    test(`${mode} ${pattern} cleans up every denied evaluation reservation`, async t => {
      const successful = ledger();
      await (await prepare(mode, pattern, workFor(successful)))("aaaa");
      assert.ok(successful.calls > 1, "evaluation must reserve memory beyond tokens");
      for (let denyAt = 2; denyAt <= successful.calls; denyAt++) {
        const memory = ledger(Infinity, denyAt);
        const run = await prepare(mode, pattern, workFor(memory));
        let allocatedAt = memory.calls;
        const admitted = () => {
          assert.equal(memory.denied, false, "allocation continued after denied admission");
          assert.ok(memory.calls > allocatedAt, "allocation needs a fresh reservation first");
          allocatedAt = memory.calls;
        };
        const nativeFrom = Array.from;
        t.mock.method(Array, "from", ((input: Iterable<unknown>) => {
          if (input === "aaaa") admitted();
          return nativeFrom(input);
        }) as typeof Array.from);
        for (const name of ["Uint8Array", "Float64Array"] as const) {
          t.mock.method(globalThis, name, new Proxy(globalThis[name], {
            construct(target, args: [number]) {
              admitted();
              return new target(...args);
            },
          }));
        }
        await assert.rejects(async () => run("aaaa"), error => error === memory.failure);
        assert.equal(memory.live, mode === "match" ? 0 : 128 + pattern.length * 64);
        t.mock.restoreAll();
      }
    });

    for (const failure of ["work", "abort"] as const) {
      test(`${mode} ${pattern} releases scratch on ${failure} during evaluation`, async () => {
        const memory = ledger();
        const controller = new AbortController();
        const work = workFor(memory, controller.signal);
        const run = await prepare(mode, pattern, work);
        const reserve = memory.allocation.reserve;
        memory.allocation.reserve = (bytes, slots) => {
          const reservation = reserve(bytes, slots);
          // Interrupt with multiple rows live, after compilation and input admission.
          if (memory.calls === 5) {
            if (failure === "work") work.remaining = 0;
            else controller.abort(new Error("cancelled"));
          }
          return reservation;
        };
        await assert.rejects(async () => run("aaaa"), { message: failure === "work" ? "work exhausted" : "cancelled" });
        assert.equal(memory.live, mode === "match" ? 0 : 128 + pattern.length * 64);
      });
    }
  }
}

test("compiled extglob preserves slices, Unicode offsets, shortest and suffix boundaries", async () => {
  const memory = ledger();
  const work = workFor(memory);
  const match = await compilePattern("+(😀|a)", work, false, true);
  assert.equal(await match("x😀a😀y", 1, 6), true);
  const boundaries = await compilePatternBoundaries("+(😀|a)", work, false, true);
  assert.deepEqual([...(await boundaries("😀a😀"))], [5, -1, 5, 5, -1, -1]);
  assert.deepEqual([...(await boundaries("😀a😀", true))], [2, -1, 3, 5, -1, -1]);
  assert.deepEqual([...(await boundaries("😀a😀", false, true))], [5, -1, 5, 5, -1, -1]);
});

test("failed extglob compilation releases its token reservation", async () => {
  for (const mode of modes) {
    const memory = ledger();
    const work = workFor(memory);
    work.remaining = 6;
    await assert.rejects(async () => (await prepare(mode, "@(a)", work))("a"), { message: "work exhausted" });
    assert.equal(memory.live, 0);
  }
});

for (const mode of modes) {
  test(`${mode} releases extglob scratch when the scheduler cancels evaluation`, async () => {
    const memory = ledger();
    const controller = new AbortController();
    const work = workFor(memory, controller.signal);
    const run = await prepare(mode, "+(a|aa)", work);
    const baseline = memory.live;
    const reason = new Error("cancelled during reachability evaluation");
    registerYieldCheckpoint(work.signal, () => {
      if (memory.calls >= 8) controller.abort(reason);
    });
    await assert.rejects(async () => run("a".repeat(32)), error => error === reason);
    assert.ok(memory.calls >= 8);
    assert.equal(memory.live, baseline);
  });
}
