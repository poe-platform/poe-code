import { describe, expect, it, vi } from "vitest";

import { dump } from "../dump.js";
import { Budget } from "../interp/budget.js";
import { restore } from "../restore.js";
import { run } from "../run.js";
import type { ModuleRegistry } from "./registry.js";

const checkpointSource =
  'import * as first from "api";\nimport * as second from "api";\nimport { read, data } from "api";\nconst saved = [first, { namespace: second }];\nlet total = 0;\nfor (let index = 0; index < 80; index += 1) total += index;\ndata.count += 1;\nconst firstValue = await first.read(data.count);\nfor (let index = 0; index < 80; index += 1) total += index;\ndata.count += 1;\nconst secondValue = await read(data.count);\nfor (let index = 0; index < 80; index += 1) total += index;\nreturn [first === second, saved[0] === saved[1].namespace,\nfirst.read === read, first.data === data, data.count, firstValue, secondValue, total];';
const checkpointExpected = [true, true, true, true, 2, 11, 12, 9480];

describe("MC-002 independent execution-local identity", () => {
  it.each([
    'import * as first from "api"; import data from "api"; import { read as operation } from "api";',
    'import data from "api"; import { read as operation } from "api"; import * as first from "api";',
    'import { default as data, read as operation } from "api"; import * as first from "api";',
    'import { read as operation } from "api"; import * as first from "api"; import data from "api";'
  ])("preserves standalone import ordering: %s", async (prefix) => {
    const data = { count: 4 };
    const read = vi.fn(async () => 17);
    const source =
      prefix +
      '\nimport * as again from "api";\n' +
      "return [first === again, first.default === data, first.data === data, first.read === operation, await again.read()];";
    const result = await run(source, {
      modules: { api: { default: data, data, read } },
      budget: new Budget({ maxSteps: 1_000 })
    });
    expect(result).toMatchObject({ ok: true, returnValue: [true, true, true, true, 17] });
    expect(read).toHaveBeenCalledOnce();
  });

  it("copies namespace data separately for overlapping and later executions", async () => {
    const hostData = { count: 0 };
    const modules = { api: { data: hostData } };
    const source =
      'import * as first from "api"; import * as again from "api"; first.data.count += 1; return [first === again, first.data.count, first];';
    const results = await Promise.all([run(source, { modules }), run(source, { modules })]);
    hostData.count = 20;
    results.push(await run(source, { modules }));
    const namespaces: unknown[] = [];
    for (const [index, result] of results.entries()) {
      expect(result.ok).toBe(true);
      if (!result.ok) throw result.error;
      const value = result.returnValue as unknown[];
      expect(value.slice(0, 2)).toEqual([true, index === 2 ? 21 : 1]);
      expect(namespaces).not.toContain(value[2]);
      namespaces.push(value[2]);
    }
    expect(hostData.count).toBe(20);
  });

  it("keeps distinct module names separate even with the same host export object", async () => {
    const exports = { data: { count: 0 } };
    const source =
      'import * as alpha from "alpha"; import * as beta from "beta"; alpha.data.count = 9; return [alpha !== beta, alpha.data.count, beta.data.count];';
    expect(await run(source, { modules: { alpha: exports, beta: exports } })).toMatchObject({
      ok: true,
      returnValue: [true, 9, 0]
    });
    expect(exports.data.count).toBe(0);
  });

  it("shares an empty namespace across repeated standalone imports", async () => {
    const source =
      'import * as first from "empty"; import * as second from "empty"; return [first === second, Object.keys(first).length];';
    expect(await run(source, { modules: { empty: {} } })).toMatchObject({
      ok: true,
      returnValue: [true, 0]
    });
  });
});

describe("MC-002 independent public replay and checkpoints", () => {
  it.each(["object", "map"])(
    "keeps aliases through three completed %s-registry replays",
    async (shape) => {
      // Completed replay checks identity; long loops belong to partial checkpoints.
      const source = checkpointSource.replaceAll('index < 80', 'index < 3');
      const expected = [true, true, true, true, 2, 11, 12, 9];
      const read = vi.fn(async (count: number) => count + 10);
      const exports = { data: { count: 0 }, read };
      const modules: ModuleRegistry =
        shape === "map" ? new Map([["api", new Map(Object.entries(exports))]]) : { api: exports };
      let result = await run(source, {
        modules,
        budget: new Budget({ maxSteps: 10_000 })
      });
      expect(result).toMatchObject({ ok: true, returnValue: expected });
      const replacement = vi.fn(async () => 999);
      for (let repeat = 0; repeat < 3; repeat += 1) {
        const snapshot = restore(JSON.parse(await dump(result)), { source });
        result = await run(source, {
          snapshot,
          modules: { api: { read: replacement } },
          budget: new Budget({ maxSteps: 10_000 })
        });
        expect(result).toMatchObject({ ok: true, returnValue: expected });
      }
      expect(read.mock.calls).toEqual([[1], [2]]);
      expect(replacement).not.toHaveBeenCalled();
      expect(exports.data.count).toBe(0);
    }
  );

  it.each([
    { steps: 25, completedCalls: 0 },
    { steps: 900, completedCalls: 1 },
    { steps: 1800, completedCalls: 2 }
  ])(
    "restores identity after a $steps-step checkpoint with $completedCalls calls",
    async ({ steps, completedCalls }) => {
      const read = vi.fn(async (count: number) => count + 10);
      const modules = { api: { data: { count: 0 }, read } };
      const execution = run(checkpointSource, { modules, budget: new Budget({ maxSteps: steps }) });
      await expect(execution).rejects.toMatchObject({ code: "budgetExceeded", budget: "steps" });
      expect(read).toHaveBeenCalledTimes(completedCalls);
      const snapshot = restore(JSON.parse(await dump(execution, { onFailure: "checkpoint" })), {
        source: checkpointSource
      });
      const recovered = await run(checkpointSource, {
        snapshot,
        modules,
        budget: new Budget({ maxSteps: 10_000 })
      });
      expect(read.mock.calls).toEqual([[1], [2]]);
      expect(recovered).toMatchObject({ ok: true, returnValue: checkpointExpected });
      const replay = await run(checkpointSource, {
        snapshot: restore(JSON.parse(await dump(recovered)), { source: checkpointSource }),
        modules,
        budget: new Budget({ maxSteps: 10_000 })
      });
      expect(replay).toMatchObject({ ok: true, returnValue: checkpointExpected });
      expect(read.mock.calls).toEqual([[1], [2]]);
      expect(modules.api.data.count).toBe(0);
    }
  );
});
