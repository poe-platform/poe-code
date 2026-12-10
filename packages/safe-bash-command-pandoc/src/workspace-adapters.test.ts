import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile, statFusePath } from "@poe-code/safe-fs/core";
import { builtInDirectContextExecutors, syncCommandEvaluators } from "safe-bash-contracts/runtime-control";
import { createPandocCommand } from "./index.js";

it("registers standalone pandoc executors without bypassing custom limits", () => {
  expect(builtInDirectContextExecutors.has(createPandocCommand().execute)).toBe(true);
  expect(builtInDirectContextExecutors.has(createPandocCommand({ limits: { inputBytes: 1 } }).execute)).toBe(false);
  expect(syncCommandEvaluators.evalSyncPandoc?.(undefined, ["--list-input-formats"])).toContain("markdown");
});

it("converts markdown with the default standalone VFS adapter", async () => {
  const output: Uint8Array[] = [], errors: Uint8Array[] = [];
  const result = await createPandocCommand({}).execute({
    command: "pandoc", args: ["-f", "markdown", "-t", "html"], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: (async function* () { yield new TextEncoder().encode("hello"); })(),
    stdout: { write: async bytes => { output.push(bytes); } },
    stderr: { write: async bytes => { errors.push(bytes); } }
  });
  expect(result).toEqual({ exitCode: 0 });
  expect(errors).toEqual([]);
  expect(new TextDecoder().decode(Buffer.concat(output))).toBe("<p>hello</p>\n");
});

it("refuses -o before publication when native atomic output is unavailable", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/input.md", new TextEncoder().encode("# Hello\n"));
  const fs = {...backing};
  delete fs.publish;
  const errors: Uint8Array[] = [];
  const result = await createPandocCommand({}).execute({
    command: "pandoc", args: ["/input.md", "-o", "/output.html"], cwd: "/", env: {},
    fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: { write: async bytes => { errors.push(bytes); } }
  });
  expect(result).toEqual({ exitCode: 3 });
  expect(new TextDecoder().decode(Buffer.concat(errors))).toContain("E_CAPABILITY");
  await expect(statFusePath(backing, "/output.html")).rejects.toMatchObject({code: "ENOENT"});
});
