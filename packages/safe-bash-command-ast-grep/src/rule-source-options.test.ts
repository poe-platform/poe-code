import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { beforeEach, expect, it, vi } from "vitest";
import { parseOptions } from "./options.js";
import { parseRules } from "./rules.js";
import { run } from "./test-support.js";

vi.mock("./rules.js", { spy: true });
beforeEach(() => vi.clearAllMocks());

const yaml = "id: inline\nlanguage: TS\nrule: {pattern: x}\nfix: y\n";

for (const flag of ["-r", "--rule"]) {
  for (const inlineFirst of [false, true]) {
    it(`rejects ${flag} and inline rules before parsing or I/O, inline first: ${inlineFirst}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/rules.yml", new TextEncoder().encode(yaml));
      await writeFuseFile(fs, "/a.ts", new TextEncoder().encode("x;"));
      const lookup = vi.spyOn(fs, "lookup");
      const open = vi.spyOn(fs, "open");
      const stdin = vi.fn(async function* () { yield new TextEncoder().encode("x;"); });
      const sources = inlineFirst
        ? ["--inline-rules", yaml, flag, "rules.yml"]
        : [flag, "rules.yml", "--inline-rules", yaml];
      for (const tail of [["-U", "a.ts"], ["--stdin"]]) {
        const result = await run(["scan", ...sources, ...tail], {}, "", { maxInputBytes: 1 }, {
          fs, stdin: { [Symbol.asyncIterator]: stdin }
        });
        expect(result.exitCode).toBe(2);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("ast-grep: --rule cannot be combined with --inline-rules\n");
      }
      expect(parseRules).not.toHaveBeenCalled();
      expect(lookup).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
      expect(stdin).not.toHaveBeenCalled();
      expect(new TextDecoder().decode(await readFuseFile(fs, "/a.ts"))).toBe("x;");
      expect(new TextDecoder().decode(await readFuseFile(fs, "/rules.yml"))).toBe(yaml);
    });
  }
}

it.each([
  ["--rule=rules.yml", `--inline-rules=${yaml}`],
  [`--inline-rules=${yaml}`, "-rrules.yml"],
  ["--rule=", `--inline-rules=${yaml}`],
  ["--rule=rules.yml", "--inline-rules="]
])("rejects conflicting sources including attached and empty values: %j", (...args) => {
  expect(() => parseOptions(["scan", ...args]))
    .toThrow("--rule cannot be combined with --inline-rules");
});

it.each([["-r", "rules.yml"], ["--rule", "rules.yml"], ["--inline-rules", yaml]])(
  "still updates files using a single rule source: %j", async (...args) => {
    const result = await run(["scan", ...args, "-U", "--json=stream", "a.ts"], {
      "/rules.yml": yaml, "/a.ts": "x;"
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({ ruleId: "inline", text: "x", replacement: "y" });
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/a.ts"))).toBe("y;");
  }
);
