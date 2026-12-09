import { describe, expect, it } from "vitest";
import nodeTruth from "./fs.node-truth.json" with { type: "json" };
import { driveCase, FS_CONFORMANCE_CASES, readRecordedOutcome, toRecordedObserved, type NodeTruthFixture } from "./fs.conformance-cases.js";

const recorded = (nodeTruth as NodeTruthFixture).platforms[process.platform];
const byTitle = new Map(recorded?.cases.map(entry => [entry.title, entry]));

// The native core reports filesystem errno codes. Node's recursive copy/removal
// helpers add API-specific prefixes; traversal syscall names and host errno
// numbers are deliberately outside this portable behavior comparison.
function outcome(value: unknown, node = false): unknown {
  const result = value as Record<string, unknown>;
  if (Object.hasOwn(result, "result")) return result;
  const nodeCodes: Record<string, string> = {
    ERR_FS_EISDIR: "EISDIR", ERR_FS_CP_EEXIST: "EEXIST", ERR_FS_CP_EINVAL: "EINVAL",
    ERR_FS_CP_DIR_TO_NON_DIR: "ENOTDIR", ERR_FS_CP_NON_DIR_TO_DIR: "EISDIR"
  };
  const code = result.code;
  return code === undefined ? { name: result.name } : { code: node ? nodeCodes[String(code)] ?? code : code };
}

describe("native filesystem behavior against recorded Node outcomes", () => {
  it("has a recording for every supported case", () => {
    expect(recorded, "Record Node filesystem conformance on this platform").toBeDefined();
    expect(FS_CONFORMANCE_CASES.filter(entry => !byTitle.has(entry.title)).map(entry => entry.title)).toEqual([]);
  });
  for (const testCase of FS_CONFORMANCE_CASES) {
    it(testCase.title, async () => {
      const expected = byTitle.get(testCase.title);
      expect(expected).toBeDefined();
      const { fs } = await driveCase(testCase);
      expect(outcome(await readRecordedOutcome(testCase.invoke(fs))))
        .toEqual(outcome(toRecordedObserved(expected!), true));
    });
  }
});
