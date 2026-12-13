import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { Budget, declareHostOperation, dump, restore, run } from "../src/index.js";
import type { RunSnapshot } from "../src/run.js";
import legacyCaptures from "./fixtures/public-promise-v6.json" with { type: "json" };
import { fullSource, singleSource } from "./fixtures/public-promise-inputs.js";

const rawHistory = JSON.parse(
  readFileSync(new URL("./fixtures/ppr2-integration-history/ordered-original-red.json", import.meta.url), "utf8")
) as {
  records: Array<{
    name: string;
    saved: RunSnapshot;
    completed: RunSnapshot;
  }>;
};
const legacyHistory = JSON.parse(
  readFileSync(new URL("./fixtures/ppr2-integration-history/ordered-v6-generations.json", import.meta.url), "utf8")
) as {
  records: Array<{
    name: string;
    mode: string;
    emitted: RunSnapshot;
    captured?: RunSnapshot;
  }>;
};

describe("legacy v6 snapshots", () => {
  it.each(
    rawHistory.records.flatMap((record) =>
      (["saved", "completed"] as const).map((kind) => ({ ...record, kind }))
    )
  )(
    "original ordered raw $name/$kind is rejected without host effects",
    async (record) => {
      const source = record.name === "single" ? singleSource : fullSource;
      const snapshot = record[record.kind];
      const original = JSON.stringify(snapshot);
      expect(snapshot.executionSemantics).toBe("jobs-v6");
      expect(restore(snapshot, { source })).toBe(snapshot);
      const boundary = vi.fn(async (label: unknown) => ({ boundary: label }));
      const provider = vi.fn();
      const execution = run(source, {
        snapshot,
        bindings: { boundary: declareHostOperation(boundary, "re-issue") },
        hostCallResumeProvider: provider,
        budget: new Budget({ maxSteps: 150_000 })
      });
      // These frozen raw captures record failed replay, not valid checkpoints.
      // Restoring recorded input order preserves their original promise-position failure.
      await expect(execution).rejects.toMatchObject({
        name: "TypeError",
        message: "Promise replay references work not created at this position."
      });
      expect(boundary).not.toHaveBeenCalled();
      expect(provider).not.toHaveBeenCalled();
      expect(JSON.stringify(snapshot)).toBe(original);
      expect(snapshot.executionSemantics).toBe("jobs-v6");
    }
  );

  it.each(legacyHistory.records)(
    "preserves $name/$mode emission and continuation",
    async (record) => {
      const fixture = legacyCaptures.cases.find((candidate) => candidate.name === record.name);
      if (!fixture) throw Error("Unknown genuine v6 fixture");
      const snapshot = record.emitted;
      const original = JSON.stringify(snapshot);
      expect(snapshot.executionSemantics).toBe("jobs-v6");
      const boundary = vi.fn(async (label: unknown) => ({ boundary: label }));
      const readValue = vi.fn();
      const provider = vi.fn();
      const bindings = {
        boundary: declareHostOperation(boundary, "re-issue"),
        readValue: declareHostOperation(readValue, "re-issue")
      };
      const execution = run(fixture.source, {
        snapshot: restore(snapshot, { source: fixture.source }),
        bindings,
        hostCallResumeProvider: provider
      });
      let completed: RunSnapshot;
      if (record.mode === "failure") {
        await expect(execution).rejects.toThrow("Independent boundary failure");
        completed = JSON.parse(await dump(execution, { onFailure: "checkpoint" }));
      } else {
        expect(await execution).toMatchObject({ ok: true, returnValue: { value: 7 } });
        completed = JSON.parse(await dump(execution));
      }
      expect(completed.executionSemantics).toBe("jobs-v6");
      expect(JSON.stringify(completed.initialInputs)).toBe(JSON.stringify(snapshot.initialInputs));
      expect(JSON.stringify(completed.promiseReplay)).toBe(JSON.stringify(snapshot.promiseReplay));
      expect(JSON.stringify(completed.replay)).toBe(JSON.stringify(snapshot.replay));
      expect(JSON.stringify(snapshot)).toBe(original);
      expect(boundary).not.toHaveBeenCalled();
      expect(readValue).not.toHaveBeenCalled();
      expect(provider).not.toHaveBeenCalled();
      if (record.captured) {
        const captured = JSON.stringify(record.captured);
        expect(record.captured.executionSemantics).toBe("jobs-v6");
        const resumed = await run(fixture.source, {
          snapshot: restore(record.captured, { source: fixture.source }),
          bindings,
          hostCallResumeProvider: provider
        });
        expect(resumed).toMatchObject({
          ok: true,
          returnValue: { value: 7 },
          snapshot: { executionSemantics: "jobs-v6" }
        });
        expect(boundary.mock.calls).toEqual([["before"]]);
        expect(readValue).not.toHaveBeenCalled();
        expect(provider).not.toHaveBeenCalled();
        expect(JSON.stringify(record.captured)).toBe(captured);
        expect(JSON.parse(await dump(resumed)).executionSemantics).toBe("jobs-v6");
      }
    }
  );
});
