import { expect, it } from "vitest";
import { run } from "./test-support.js";

it.each([
  { globs: ["!*.ts", "a.ts"], output: "a.ts:1:x\n" },
  { globs: ["a.ts", "!*.ts"], output: "" },
  { globs: ["a.ts", "!*.ts", "a.ts"], output: "a.ts:1:x\n" },
  { globs: ["!*.ts", "a.ts", "!*.ts"], output: "" },
  { globs: ["!*.ts"], output: "other.js:1:x\n" },
  { globs: ["a.ts"], output: "a.ts:1:x\n" },
  { globs: ["!*.ts", "src/nested.ts"], output: "src/nested.ts:1:x\n" }
])("uses the last matching glob in $globs", async ({ globs, output }) => {
  const result = await run(["-p", "x", ...globs.flatMap(glob => ["--globs", glob])], {
    "/a.ts": "x",
    "/b.ts": "x",
    "/other.js": "x",
    "/src/nested.ts": "x"
  });
  expect(result).toMatchObject({ exitCode: output ? 0 : 1, stdout: output, stderr: "" });
});
