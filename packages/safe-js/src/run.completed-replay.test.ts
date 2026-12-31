import { describe, expect, it, vi } from "vitest";

import { run } from "./run.js";
import { dump } from "./dump.js";
import { restore } from "./restore.js";
import { createSeededRandom } from "./interp/globals/math.js";
import { serializeSafeJSSnapshot } from "./snapshot/dump-format.js";

describe("completed snapshot replay", () => {
  it("preserves legacy terminal progression and records subsequent replay history", async () => {
    const source = "return Math.random();";
    const original = await run(source, { randomSeed: 123 });
    if (original.snapshot.random === undefined) throw new Error("Missing random state");
    const legacy = {
      version: 1,
      sourceHash: original.snapshot.sourceHash,
      bindings: {},
      random: { seed: 123, state: original.snapshot.random.state }
    };
    const resumed = await run(source, { snapshot: legacy });
    const expected = createSeededRandom(legacy.random.state).next();
    expect(resumed).toMatchObject({ ok: true, returnValue: expected });
    const repeated = await run(source, {
      snapshot: JSON.parse(serializeSafeJSSnapshot(resumed.snapshot))
    });
    expect(repeated).toMatchObject({ ok: true, returnValue: expected });
  });

  it("does not invoke user code in a malformed replay error marker", async () => {
    const source = "return 1;";
    const original = await run(source);
    const stringify = vi.fn(() => "unavailable");
    const read = vi.fn(() => "unavailable");
    const markers = [
      { ...original.snapshot, replayError: { toString: stringify } },
      Object.defineProperty({ ...original.snapshot }, "replayError", {
        enumerable: true,
        get: read
      })
    ];
    for (const snapshot of markers) {
      expect(() => serializeSafeJSSnapshot(snapshot)).toThrow(/not replayable/);
      expect(() => restore(snapshot, { source })).toThrow();
    }
    expect(stringify).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("preserves guest failure without host warnings when replay contains native callables", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(run('await load(); throw new Error("guest failure");', {
        bindings: { load: async () => ({ callback: () => 1 }) }
      })).rejects.toThrow("guest failure");
      expect(warning).not.toHaveBeenCalled();
    } finally { warning.mockRestore(); }
  });

  it.each([false, true])("reports unavailable checkpoints without blocking guest failure (entry point=%s)", async entryPoint => {
    const snapshots: import("./snapshot/backend.js").Snapshot[] = [];
    const tick = Promise.withResolvers<void>();
    const waiting = Promise.withResolvers<void>();
    const clock = vi.spyOn(Date, "now").mockReturnValue(0);
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const body = 'const retained = await load(); await tick(); throw new Error("guest failure");';
    try {
      const execution = run(entryPoint ? `export default async function () { ${body} }` : body, {
        ...(entryPoint ? { entryPointArgs: [] } : {}),
        bindings: {
          load: async () => ({ callback: () => 1 }),
          tick: () => { clock.mockReturnValue(2); waiting.resolve(); return tick.promise; }
        },
        snapshotIntervalMs: 1,
        snapshotBackend: {
          async read() { return undefined; }, async remove() {},
          async write(snapshot) { snapshots.push(snapshot); }
        }
      });
      const captured = dump(execution);
      await waiting.promise;
      await expect(captured).rejects.toThrow(/durable capability or promise continuation/);
      tick.resolve();
      await expect(execution).rejects.toThrow("guest failure");
      expect(snapshots).toHaveLength(1);
      expect(snapshots[0]?.replayError).toBeUndefined();
      if (entryPoint) {
        // The finished entry point no longer retains its local native function.
        const saved = restore(JSON.parse(serializeSafeJSSnapshot(snapshots[0]!)), {
          source: `export default async function () { ${body} }`
        });
        const repeated = vi.fn(() => { throw new Error("Repeated completed host call"); });
        const tickAgain = vi.fn(() => { throw new Error("Repeated completed wait"); });
        await expect(run(`export default async function () { ${body} }`, {
          snapshot: saved, entryPointArgs: [], bindings: {load: repeated, tick: tickAgain}
        }))
          .rejects.toThrow("guest failure");
        expect(repeated).not.toHaveBeenCalled();
        expect(tickAgain).not.toHaveBeenCalled();
      } else expect(() => serializeSafeJSSnapshot(snapshots[0]!)).toThrow(/durable capability or promise continuation/);
      expect(warning).not.toHaveBeenCalled();
    } finally { tick.resolve(); clock.mockRestore(); warning.mockRestore(); }
  });

  it(
    "keeps ordinary execution available but refuses incomplete native function snapshots",
    async () => {
      const source = "const value = await load(); return value();";
      const load = vi.fn(async () => () => 1);
      const execution = run(source, { bindings: { load } });
      const original = await execution;
      expect(original).toMatchObject({ ok: true, returnValue: 1 });
      expect(original.snapshot.replayError).toBeUndefined();
      expect(() => serializeSafeJSSnapshot(original.snapshot)).toThrow(/durable capability or promise continuation/);
      await expect(dump(original)).rejects.toThrow(/durable capability or promise continuation/);
      await expect(dump(execution)).rejects.toThrow(/durable capability or promise continuation/);
      expect(() => restore(original.snapshot, { source })).toThrow(/durable capability or promise continuation/);
      expect(() => restore(JSON.parse(JSON.stringify(original.snapshot)), { source })).toThrow(
        /saved execution frame/
      );
      expect(load).toHaveBeenCalledOnce();
    }
  );

  it.each(["snapshot", "result", "execution"] as const)("replays a newly imported settled nested Promise from the %s dump route", async route => {
    const source = "const value = await load(); return await value.settled;";
    const load = vi.fn(async () => ({ settled: Promise.resolve(1) }));
    const execution = run(source, { bindings: { load } });
    const original = await execution;
    expect(original).toMatchObject({ ok: true, returnValue: 1 });
    expect(original.snapshot.replayError).toBeUndefined();
    const saved = route === "snapshot" ? serializeSafeJSSnapshot(original.snapshot)
      : await dump(route === "result" ? original : execution);
    const resumed = await run(source, { snapshot: restore(JSON.parse(saved), { source }), bindings: { load } });
    expect(resumed).toMatchObject({ ok: true, returnValue: 1 });
    expect(load).toHaveBeenCalledOnce();
  });

  it.each([1, 16, 128])(
    "replays %i draws, original inputs, and completed host results",
    async (width) => {
      let reads = 0;
      const read = async (index: number) => {
        reads += 1;
        return index + 10;
      };
      // Literal entries exercise replay without repeating guest loop/push machinery.
      const values = Array.from({ length: width }, (_, index) =>
        `[++payload.count, Math.random(), await read(${index})]`
      );
      const source = `return [${values.join(",\n")}];`;
      const original = await run(source, { bindings: { read, payload: { count: 3 } } });
      expect(original.ok).toBe(true);
      if (!original.ok) throw new Error("Expected successful execution");
      expect(original.returnValue).toHaveLength(width);
      expect(original.returnValue).toEqual(Array.from({ length: width }, (_, index) => [
        index + 4, expect.any(Number), index + 10
      ]));
      expect(reads).toBe(width);
      let snapshot = JSON.parse(serializeSafeJSSnapshot(original.snapshot));
      for (let iteration = 0; iteration < 3; iteration++) {
        const resumed = await run(source, { snapshot, bindings: { read } });
        expect(resumed.ok).toBe(true);
        if (!resumed.ok) throw new Error("Expected successful replay");
        expect(resumed.returnValue).toEqual(original.returnValue);
        expect(reads).toBe(width);
        snapshot = JSON.parse(serializeSafeJSSnapshot(resumed.snapshot));
      }
    }
  );

  it("reconstructs returned source functions from a completed host journal", async () => {
    let invocations = 0;
    const echo = async (callback: unknown) => {
      invocations++;
      return callback;
    };
    const source =
      "let count = 0; const callback = await echo(() => ++count + Math.random()); return [callback(), callback()];";
    const original = await run(source, { bindings: { echo } });
    const snapshot = JSON.parse(serializeSafeJSSnapshot(original.snapshot));
    const resumed = await run(source, { snapshot, bindings: { echo } });
    expect(resumed).toMatchObject({
      ok: true,
      returnValue: original.ok ? original.returnValue : undefined
    });
    expect(invocations).toBe(1);
  });
});
