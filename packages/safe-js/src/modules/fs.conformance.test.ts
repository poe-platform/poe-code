import { describe, expect, it } from "vitest";
import nodeTruth from "./fs.node-truth.json" with { type: "json" };
import { driveCase, FS_CONFORMANCE_CASES, readRecordedOutcome, toRecordedObserved, type NodeTruthFixture } from "./fs.conformance.fixture.js";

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

it("has a native recording for this host", () => {
  expect((nodeTruth as NodeTruthFixture).platforms[process.platform]).toBeDefined();
});

it("preserves ENOTSUP outside the directory-source copy case", () => {
  expect(outcome({ code: "ENOTSUP" }, true)).toEqual({ code: "ENOTSUP" });
});

describe.each(Object.entries((nodeTruth as NodeTruthFixture).platforms))("native filesystem behavior against recorded Node outcomes (%s)", (_platform, recorded) => {
  const byTitle = new Map(recorded.cases.map(entry => [entry.title, entry]));
  it("has a recording for every supported case", () => {
    expect(FS_CONFORMANCE_CASES.filter(entry => !byTitle.has(entry.title)).map(entry => entry.title)).toEqual([]);
  });
  for (const testCase of FS_CONFORMANCE_CASES) {
    it(testCase.title, async () => {
      const expected = byTitle.get(testCase.title);
      expect(expected).toBeDefined();
      const { fs } = await driveCase(testCase);
      expect(outcome(await readRecordedOutcome(testCase.invoke(fs))))
        .toEqual(testCase.portableCode ? { code: testCase.portableCode } : outcome(toRecordedObserved(expected!), true));
    });
  }
});

it("directory copy rejection leaves missing and existing destinations unchanged", async () => {
  const testCase = FS_CONFORMANCE_CASES.find(entry => entry.title === "copyFile where the source is a directory rejects")!;
  const { fs } = await driveCase(testCase);
  await expect(testCase.invoke(fs)).rejects.toMatchObject({ code: "EISDIR" });
  await expect(fs.stat("/repo/dest")).rejects.toMatchObject({ code: "ENOENT" });

  const bytes = new Uint8Array([0, 255, 128, 10, 65]);
  await fs.writeFile("/repo/dest", bytes);
  await expect(testCase.invoke(fs)).rejects.toMatchObject({ code: "EISDIR" });
  expect(await fs.readFile("/repo/dest", "hex")).toBe("00ff800a41");
});
