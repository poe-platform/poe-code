import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

const cases = [
  {method: "startOfDay", output: "ZonedDateTime", field: "hour", expected: 0},
  {method: "toInstant", output: "Instant", field: "epochNanoseconds", expected: 0n},
  {method: "toPlainDate", output: "PlainDate", field: "day", expected: 31},
  {method: "toPlainTime", output: "PlainTime", field: "hour", expected: 19},
  {method: "toPlainDateTime", output: "PlainDateTime", field: "hour", expected: 19}
];

it.each(cases.flatMap(entry => ["run", "extension", "module"].map(mode => ({...entry, mode}))))(
  "retains ZonedDateTime $method result through memory admission in $mode execution",
  async ({method, output, field, expected, mode}) => {
    const options = mode === "extension" ? {extensions: []} : mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {};
    const source = `let reads=0;const value=new Temporal.ZonedDateTime(0n,"America/New_York","gregory");mark();
      reads++;const result=value.${method}();
      ${mode === "module" ? "export const answer=" : "return "}[result.${field},reads,Object.getPrototypeOf(result)===Temporal.${output}.prototype];`;
    let budget = new Budget({dataSize: 1000000}), limit = 0;
    const mark = vi.fn(() => {limit = budget.peakDataSize;});
    const baseline = await run(source, {...options, budget, bindings: {mark}});
    expect(baseline).toMatchObject({ok: true});
    expect(mode === "module" ? baseline.returnValue.answer : baseline.returnValue).toEqual([expected, 1, true]);
    budget = new Budget({dataSize: limit});
    mark.mockClear();
    const task = run(source, {...options, budget, bindings: {mark}});
    await expect(task).rejects.toMatchObject({budget: "dataSize"});
    expect(mark).toHaveBeenCalledOnce();
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution ?? snapshot.moduleGraph).toBeDefined();
    mark.mockImplementation(() => {throw new Error("Repeated completed prefix");});
    for (let fork = 0; fork < 2; fork++) {
      const restored = await run(source, {...options, snapshot: structuredClone(snapshot), bindings: {mark}});
      expect(restored).toMatchObject({ok: true});
      expect(mode === "module" ? restored.returnValue.answer : restored.returnValue).toEqual([expected, 1, true]);
    }
    expect(mark).toHaveBeenCalledOnce();
    if (mode === "run" && method === "startOfDay") {
      for (const change of ["missing result", "wrong result", "lookup depth", "frame phase"]) {
        const invalid = structuredClone(snapshot), heap = invalid.heap as Record<string, any>;
        const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "Temporal.ZonedDateTime.startOfDay")!;
        const state = heap[frame.state.id].entries;
        if (change === "missing result") delete state.result;
        if (change === "wrong result") state.result = null;
        if (change === "lookup depth") heap[state.lookup.id].entries.depth = -1;
        if (change === "frame phase") frame.phase = "read";
        await expect(run(source, {snapshot: invalid, bindings: {mark}}), change).rejects.toMatchObject({name: "SnapshotValidationError"});
      }
    }
  }
);
