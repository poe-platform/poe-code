import { cooperationCases } from "./command-cooperation.fixture.js";
import { expect } from "vitest";
import { createCsvcutCommand, parseCsvRecords } from "../packages/safe-bash-command-csvcut/src/index.js";
cooperationCases([
  ["csvcut-engine", createCsvcutCommand, ["-c", "1,3"], "a,b,c\n" + "1,2,3\n".repeat(5000), {}],
  ["csv-parser", () => ({ name: "csv-parser", description: "test CSV engine", async execute(context) {
    let rows = 0;
    for await (const row of parseCsvRecords(() => context.stdin, { signal: context.signal })) {
      if (rows === 0) expect(row.cells).toHaveLength(3);
      rows++;
    }
    expect(rows).toBe(5001);
    return { exitCode: 0 };
  } }), [], "a,b,c\n" + "1,2,3\n".repeat(5000), {}]
]);
