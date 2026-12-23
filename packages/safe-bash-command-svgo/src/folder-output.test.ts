import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import {
  createCommandArguments, dirname, mkdirFusePath, readFuseFile, statFusePath,
  toByteSource, writeFuseFile
} from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createSvgoCommand, type SvgoCommandsOptions } from "./index.js";

const source = "<svg><!-- remove --><text>Hello</text></svg>";
const optimized = "<svg><text>Hello</text></svg>";

async function run(args: string[], config?: string, options: SvgoCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const name of ["keep.svg", "draft.svg", "nested/inner.SVG"]) {
    const path = "/assets/" + name;
    await mkdirFusePath(fs, dirname(path), { recursive: true });
    await writeFuseFile(fs, path, new TextEncoder().encode(source));
  }
  if (config) await writeFuseFile(fs, "/svgo.config.mjs", new TextEncoder().encode(config));
  let stdout = "", stderr = "";
  const result = await createSvgoCommand(options).execute({
    command: "svgo", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  return { ...result, stdout, stderr, fs };
}

// SVGO 4.0.0 prints this exact prefix before the variable per-file timings.
test.each([false, true])("announces folder processing with recursive=%s", async (recursive) => {
  const result = await run([
    "-f", "assets", ...(recursive ? ["-r"] : []), "--exclude", "^draft", "-o", "optimized"
  ]);
  try {
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(result.stdout.startsWith("Processing directory 'assets':\n\n\nkeep.svg:\n")).toBe(true);
    expect(result.stdout.split("Processing directory")).toHaveLength(2);
    expect(result.stdout.includes("\ninner.SVG:\n")).toBe(recursive);
    expect(result.stdout).not.toContain("draft.svg:");
    expect(await readFuseFile(result.fs, "/optimized/keep.svg")).toEqual(new TextEncoder().encode(optimized));
    expect(await readFuseFile(result.fs, "/assets/keep.svg")).toEqual(new TextEncoder().encode(source));
    await expect(statFusePath(result.fs, "/optimized/draft.svg")).rejects.toMatchObject({ code: "ENOENT" });
    if (recursive)
      expect(await readFuseFile(result.fs, "/optimized/nested/inner.SVG")).toEqual(new TextEncoder().encode(optimized));
    else
      await expect(statFusePath(result.fs, "/optimized/nested/inner.SVG")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await result.fs.destroy(); }
});

test.each([
  { args: ["--quiet"], config: undefined },
  { args: [], config: "export default {quiet: true, recursive: true};" }
])("suppresses the folder announcement and statistics with $args $config", async ({ args, config }) => {
  const result = await run(["-f", "assets", "-r", "--exclude", "^draft", "-o", "optimized", ...args], config);
  try {
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    for (const name of ["keep.svg", "nested/inner.SVG"])
      expect(await readFuseFile(result.fs, "/optimized/" + name)).toEqual(new TextEncoder().encode(optimized));
  } finally { await result.fs.destroy(); }
});

test("announces directory operands but leaves single-file statistics unchanged", async () => {
  for (const input of ["assets", "assets/keep.svg"]) {
    const result = await run([input, "--exclude", "^draft"]);
    try {
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      expect(result.stdout.startsWith(input === "assets"
        ? "Processing directory 'assets':\n\n\nkeep.svg:\n"
        : "\nkeep.svg:\nDone in ")).toBe(true);
    } finally { await result.fs.destroy(); }
  }
});

test("bounds the announcement before emitting it or changing files", async () => {
  const result = await run(["-f", "assets"], undefined, { limits: { maxOutputBytes: 1 } });
  try {
    expect(result).toMatchObject({ exitCode: 1, stdout: "" });
    expect(result.stderr).toContain("output byte limit exceeded");
    expect(await readFuseFile(result.fs, "/assets/keep.svg")).toEqual(new TextEncoder().encode(source));
  } finally { await result.fs.destroy(); }
});
