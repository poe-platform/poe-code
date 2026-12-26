import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { layoutCommand } from "./index.js";

test.each([
  { args: [], shape: '<ellipse fill="none" stroke="#000000"', font: 'font-family="Times,serif" font-size="14" fill="#000000"' },
  {
    args: ["-Nshape=box", "-Nstyle=rounded,filled", "-Nfillcolor=yellow", "-Nfontname=Helvetica", "-Nfontsize=18"],
    shape: '<rect fill="#ffff00" stroke="#000000"', font: 'font-family="Helvetica" font-size="18" fill="#000000"'
  }
])("dot renders default and overridden appearance: $args", async ({ args, shape, font }) => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "";
  let stderr = "";
  const result = await layoutCommand("dot", {}).execute({
    command: "dot", args: createCommandArguments(["-Tsvg", "-o", "out.svg", ...args]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: toByteSource("digraph { a -> b }"),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  expect(result.exitCode).toBe(0);
  expect(stdout).toBe("");
  expect(stderr).toBe("");
  const svg = new TextDecoder().decode(await readFuseFile(fs, "/out.svg"));
  expect(svg).toContain(shape);
  expect(svg).toContain(font);
  expect(svg).toContain('<path fill="none" stroke="#000000"');
});
