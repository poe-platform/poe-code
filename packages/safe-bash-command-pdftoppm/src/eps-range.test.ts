import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { runPdftocairoCli, runPdftocairoCliSync } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/eps-range.pdf", import.meta.url)));

// Poppler 24.02 rejects the clamped range before applying odd/even filters.
it.each([
  [], ["-f", "1", "-l", "2"], ["-l", "99"],
  ["-f", "1", "-l", "2", "-e"], ["-o"], ["-o", "-e"], ["-q"],
].map(flags => ({ flags })))("rejects buffered multi-page EPS $flags before publication", async ({ flags }) => {
  for (const output of ["out.eps", "-"]) {
    const files = new Map([["in.pdf", input], ["out.eps", new TextEncoder().encode("KEEP")]]);
    const before = new Map(files);
    const result = await runPdftocairoCli(["-eps", "-r", "72", ...flags, "in.pdf", output], files);
    expect(result).toEqual({ exitCode: 99, stdout: "", stderr: "EPS files can only contain one page.\n" });
    expect(files).toEqual(before);
  }
});

it.each([
  ["-f", "2", "-l", "2"], ["-f", "2", "-l", "99"], ["-f", "2"], ["-f", "2", "-e"],
].map(flags => ({ flags })))("accepts a single clamped EPS page $flags", async ({ flags }) => {
  for (const output of ["out.eps", "-"]) {
    const files = new Map([["in.pdf", input]]);
    const result = await runPdftocairoCli(["-eps", "-r", "72", ...flags, "in.pdf", output], files);
    expect(result.exitCode).toBe(0);
    const text = new TextDecoder().decode(output === "-" ? result.stdoutBytes : files.get(output));
    expect(text).toContain("%%Pages: 1\n");
    expect(text).toContain("0 0 1 setrgbcolor");
    expect(text).toContain("60 0 rlineto 0 40 rlineto");
    expect(text).not.toContain("colorimage");
  }
});

it("applies EPS validation through the synchronous API", () => {
  const files = new Map([["in.pdf", input]]);
  expect(runPdftocairoCliSync(["-eps", "in.pdf", "out.eps"], files)).toEqual({
    exitCode: 99, stdout: "", stderr: "EPS files can only contain one page.\n",
  });
  expect(files.has("out.eps")).toBe(false);
  expect(runPdftocairoCliSync(["-eps", "-r", "72", "-f", "2", "in.pdf", "-"], files).exitCode).toBe(0);
});
