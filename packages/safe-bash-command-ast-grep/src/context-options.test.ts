import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, it, vi } from "vitest";
import { parseOptions } from "./options.js";
import { run } from "./test-support.js";

for (const context of ["-C", "--context"]) {
  for (const directional of ["-A", "--after", "-B", "--before"]) {
    for (const [first, second] of [[context, directional], [directional, context]] as const) {
      it.each(["0", "1"])(`rejects ${first} with ${second} even with count %s`, count => {
        expect(() => parseOptions(["-p", "x", first, count, second, "2"]))
          .toThrow("--context cannot be combined with --after or --before");
      });
    }
  }
}

it("rejects conflicting equals-form options", () => {
  expect(() => parseOptions(["-p", "x", "--after=0", "--context=0"]))
    .toThrow("--context cannot be combined with --after or --before");
});

it.each([
  ["-A", 0, 2], ["--after", 0, 2],
  ["-B", 2, 0], ["--before", 2, 0],
  ["-C", 2, 2], ["--context", 2, 2]
] as const)("accepts standalone %s", (flag, before, after) => {
  expect(parseOptions(["-p", "x", flag, "2"])).toMatchObject({ before, after });
});

it.each([
  ["-A", "2", "-B", "1"],
  ["--before", "1", "--after", "2"]
])("accepts independent before and after counts: %j", (...args) => {
  expect(parseOptions(["-p", "x", ...args])).toMatchObject({ before: 1, after: 2 });
});

it.each(["ast-grep", "sg"])("%s rejects conflicts before filesystem or stdin access", async command => {
  const fs = createMemoryFuseFileSystem();
  const lookup = vi.spyOn(fs, "lookup");
  const open = vi.spyOn(fs, "open");
  const stdin = vi.fn(async function* () { yield new TextEncoder().encode("x"); });
  for (const args of [
    ["-p", "x", "-C", "1", "-A", "2"],
    ["scan", "-r", "rule.yml", "--before", "0", "--context", "0"],
    ["-p", "x", "--stdin", "-l", "ts", "-C", "0", "-B", "0"]
  ]) {
    const result = await run(args, {}, "", {}, { command, fs, stdin: { [Symbol.asyncIterator]: stdin } });
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(`${command}: --context cannot be combined with --after or --before\n`);
  }
  expect(lookup).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(stdin).not.toHaveBeenCalled();
});
