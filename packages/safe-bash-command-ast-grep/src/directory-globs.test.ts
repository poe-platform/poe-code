import { readFuseDirectory, readFuseFile, statFusePath } from "@poe-code/safe-fs/core";
import { readFuseFile as readStoredFile } from "@poe-code/safe-fs/runtime-core";
import { afterEach, expect, it, vi } from "vitest";
import { run } from "./test-support.js";

vi.mock("@poe-code/safe-fs/core", async importOriginal => {
  const fs = await importOriginal<typeof import("@poe-code/safe-fs/core")>();
  return {
    ...fs,
    readFuseDirectory: vi.fn(fs.readFuseDirectory),
    readFuseFile: vi.fn(fs.readFuseFile),
    statFusePath: vi.fn(fs.statFusePath)
  };
});
afterEach(() => vi.clearAllMocks());

// ast-grep 0.45.3 InputArgs applies ordered overrides to files and directories:
// https://github.com/ast-grep/ast-grep/blob/0.45.3/crates/cli/src/utils/args.rs#L47-L99
it.each([
  { glob: "!skip", root: "/" },
  { glob: "!skip", root: "/src/" },
  { glob: "!src/skip", root: "/src/" }
])("prunes $glob before reading directories or descendants under $root", async ({ glob, root }) => {
  const result = await run(["-p", "x", "--globs", glob, "--json=stream"], {
    [`${root}skip/a.ts`]: "x",
    [`${root}skip/deeper/b.ts`]: "x",
    [`${root}keep/a.ts`]: "x"
  });
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(result.stdout.trim().split("\n").map(line => JSON.parse(line)))
    .toMatchObject([{ file: `${root.slice(1)}keep/a.ts`, text: "x" }]);
  expect(vi.mocked(readFuseDirectory).mock.calls.map(([, path]) => path)
    .filter(path => typeof path === "string" && (path === `${root}skip` || path.startsWith(`${root}skip/`)))).toEqual([]);
  expect(vi.mocked(statFusePath).mock.calls.map(([, path]) => path)
    .filter(path => typeof path === "string" && path.startsWith(`${root}skip/`))).toEqual([]);
  expect(vi.mocked(readFuseFile).mock.calls.map(([, path]) => path)).toEqual([`${root}keep/a.ts`]);
});

it("leaves excluded descendants unchanged during updates", async () => {
  const result = await run(["-p", "x", "-r", "y", "-U", "--globs", "!skip"], {
    "/skip/a.ts": "x",
    "/keep/a.ts": "x"
  });
  expect(result.exitCode).toBe(0);
  expect(new TextDecoder().decode(await readStoredFile(result.fs, "/skip/a.ts"))).toBe("x");
  expect(new TextDecoder().decode(await readStoredFile(result.fs, "/keep/a.ts"))).toBe("y");
});

it.each([
  { globs: ["*.ts", "!skip", "skip"], output: "skip/a.ts:1:x\n" },
  { globs: ["*.ts", "skip", "!skip"], output: "" },
  { globs: ["!skip", "skip/a.ts"], output: "" }
])("uses directory override order without reopening pruned parents: $globs", async ({ globs, output }) => {
  const result = await run(["-p", "x", ...globs.flatMap(glob => ["--globs", glob])], {
    "/skip/a.ts": "x"
  });
  expect(result).toMatchObject({ exitCode: output ? 0 : 1, stdout: output, stderr: "" });
});

it("anchors slash-qualified exclusions to cwd", async () => {
  const result = await run(["-p", "x", "--globs", "!src/skip"], {
    "/project/src/skip/a.ts": "x",
    "/project/other/src/skip/a.ts": "x"
  }, "", {}, { cwd: "/project" });
  expect(result).toMatchObject({ exitCode: 0, stdout: "other/src/skip/a.ts:1:x\n", stderr: "" });
});

it("does not charge excluded descendants to directory, file or input limits", async () => {
  const result = await run(["-p", "x", "--globs", "!skip"], {
    "/skip/a.ts": "x".repeat(100),
    "/skip/deeper/b.ts": "x",
    "/keep/a.ts": "x"
  }, "", { maxDirectoryEntries: 4, maxFiles: 1, maxInputBytes: 1 });
  expect(result).toMatchObject({ exitCode: 0, stdout: "keep/a.ts:1:x\n", stderr: "" });
});
