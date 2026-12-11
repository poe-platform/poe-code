import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createGetoptsState, scanGetopts, withGetoptsIndex } from "../../../src/shell/getopts.js";
import type { GetoptsScanResult } from "../../../src/shell/getopts.js";
import { options, view } from "./helpers.js";

interface ScanFact {
  operation: "scan";
  optstring: string;
  args: string[];
  reportErrors: boolean;
  source: { rawFile: string; caseId: string; profile: string; line: string };
  expected: Omit<GetoptsScanResult, "state">;
}

interface Cohort {
  projectedScanObservations: number;
  selectedNativeScriptCases: number;
  nativeCaseInvocations: number;
  fixtures: { id: string; operations: (ScanFact | { operation: "index"; value: number })[] }[];
}

const cohort = JSON.parse(readFileSync(new URL("./evidence/scanner-facts.json", import.meta.url), "utf8")) as Cohort;

for (const fixture of cohort.fixtures) {
  test(`frozen Bash5.3 scanner projection: ${fixture.id}`, async () => {
    let state = createGetoptsState();
    for (const operation of fixture.operations) {
      if (operation.operation === "index") {
        state = withGetoptsIndex(state, operation.value);
        continue;
      }
      const result = await scanGetopts(state, operation.optstring, operation.args, options({}, operation.reportErrors));
      assert.deepEqual(view(result), operation.expected, operation.source.line);
      state = result.state;
    }
  });
}
