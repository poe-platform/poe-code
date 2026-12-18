import { expect, it } from "vitest";
import { parseOptions } from "./options.js";
import { run } from "./test-support.js";

it.each([
  [[], "-p", "x=y", { pattern: "x=y" }],
  [["-p", "x"], "-r", "y=z", { rewrite: "y=z" }],
  [["-p", "x"], "-l", "ts", { language: "typescript" }],
  [["-p", "x"], "-A", "1", { before: 0, after: 1 }],
  [["-p", "x"], "-B", "1", { before: 1, after: 0 }],
  [["-p", "x"], "-C", "1", { before: 1, after: 1 }],
  [["scan"], "-r", "rule.yml", { ruleFile: "rule.yml" }]
] as const)("accepts separate, equals and attached values: %j %s", (prefix, flag, value, expected) => {
  const separate = parseOptions([...prefix, flag, value, "a.ts"]);
  expect(separate).toMatchObject({ ...expected, paths: ["a.ts"] });
  expect(parseOptions([...prefix, `${flag}=${value}`, "a.ts"])).toEqual(separate);
  expect(parseOptions([...prefix, `${flag}${value}`, "a.ts"])).toEqual(separate);
});

it.each(["-p", "-r", "-l", "-A", "-B", "-C"])("preserves missing-value errors for %s", flag => {
  expect(() => parseOptions(["-p", "x", flag])).toThrow(`missing value for ${flag}`);
});

it("preserves attached-looking paths after --", () => {
  expect(parseOptions(["-px", "--", "-lts", "-A1", "-rfile.yml"])).toMatchObject({
    pattern: "x",
    paths: ["-lts", "-A1", "-rfile.yml"]
  });
});

it("preserves equals and leading dashes inside attached values", () => {
  expect(parseOptions(["-p=x=y", "-r-y=z"])).toMatchObject({ pattern: "x=y", rewrite: "-y=z" });
});

it("finds the same stdin match with attached and separate short values", async () => {
  const attached = await run(["--stdin", "-lts", "-px", "--json=compact"], {}, "x");
  const separate = await run(["--stdin", "-l", "ts", "-p", "x", "--json=compact"], {}, "x");
  expect(attached.exitCode).toBe(0);
  expect(attached.stderr).toBe("");
  expect(attached.stdout).toBe(separate.stdout);
  expect(separate.exitCode).toBe(0);
  expect(separate.stderr).toBe("");
  expect(JSON.parse(attached.stdout)).toMatchObject([{ text: "x" }]);
});
