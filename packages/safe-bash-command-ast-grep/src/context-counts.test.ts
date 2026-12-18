import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, it, vi } from "vitest";
import { parseOptions } from "./options.js";
import { run } from "./test-support.js";

for (const flag of ["-A", "--after", "-B", "--before", "-C", "--context"]) {
  it.each(["0", "1", "65535", "00001", "+1", "+65535"])(`accepts decimal u16 ${flag} %s`, count => {
    for (const args of [[flag, count], [`${flag}=${count}`]]) {
      expect(parseOptions(["-p", "x", ...args])).toMatchObject({
        before: flag === "-A" || flag === "--after" ? 0 : Number(count),
        after: flag === "-B" || flag === "--before" ? 0 : Number(count)
      });
    }
  });

  it.each([
    "0x10", "0b10", "0o10", "", "1e2", "65536", "+65536", "99999999999999999999",
    "-1", "-0", "1.5", "1.0", " 1", "1 ", "\t", "+", "++1", "1_000", "１", "NaN", "Infinity"
  ])(`rejects ${flag} %j before I/O`, async count => {
    const fs = createMemoryFuseFileSystem();
    const lookup = vi.spyOn(fs, "lookup");
    const open = vi.spyOn(fs, "open");
    const stdin = vi.fn(async function* () { yield new TextEncoder().encode("x"); });
    for (const args of [[flag, count], [`${flag}=${count}`]]) {
      const result = await run(["-p", "x", "--stdin", "-l", "ts", ...args], {}, "", {}, {
        fs, stdin: { [Symbol.asyncIterator]: stdin }
      });
      expect(result.exitCode).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("ast-grep: invalid context count\n");
    }
    expect(lookup).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(stdin).not.toHaveBeenCalled();
  });
}

it("rejects an invalid count through the sg alias", async () => {
  const result = await run(["-p", "x", "-C", "0x10"], {}, "", {}, { command: "sg" });
  expect(result.exitCode).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("sg: invalid context count\n");
});

it("clips maximum context to source lines and retains output byte limits", async () => {
  const source = "// before\nf(a);\n// after";
  const args = ["-p", "f($X)", "--stdin", "-l", "ts", "--json=stream", "-C", "65535"];
  const result = await run(args, {}, source);
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout).lines).toBe(source);
  const limited = await run(args, {}, source, { maxOutputBytes: new TextEncoder().encode(result.stdout).length - 1 });
  expect(limited.exitCode).toBe(2);
  expect(limited.stdout).toBe("");
  expect(limited.stderr).toContain("output byte limit exceeded");
});
