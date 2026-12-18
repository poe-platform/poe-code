import { beforeEach, expect, it, vi } from "vitest";
import { parseCode } from "@poe-code/ts-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { run } from "./test-support.js";

vi.mock("@poe-code/ts-ast", { spy: true });
vi.mock("@poe-code/safe-fs/core", { spy: true });
beforeEach(() => vi.clearAllMocks());

it("restricts explicit-language rewrites to matching source files before reading or parsing", async () => {
  const files = { "/a.ts": "x", "/notes.txt": "x", "/other.py": "x", "/page.html": "x" };
  const result = await run(["-l", "ts", "-p", "x", "-r", "y", "-U", "."], files);
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "Applied 1 changes\n" });
  expect(vi.mocked(readFuseFile).mock.calls.map(([, path]) => path)).toEqual(["/a.ts"]);
  expect(vi.mocked(parseCode).mock.calls).toEqual([["x", "typescript"]]);
  for (const [path, source] of Object.entries(files)) {
    expect(new TextDecoder().decode(await readFuseFile(result.fs, path))).toBe(path === "/a.ts" ? "y" : source);
  }
});

it.each(["notes.txt", "extensionless", "other.py"])("skips an explicit %s path without reading or parsing", async path => {
  const result = await run(["--lang=ts", "-p", "x", "--json=compact", path], { ["/" + path]: "x" });
  expect(result).toMatchObject({ exitCode: 1, stdout: "[]\n", stderr: "" });
  expect(readFuseFile).not.toHaveBeenCalled();
  expect(parseCode).not.toHaveBeenCalled();
});

it("ignores unrelated binary input before UTF-8 decoding and input/file accounting", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.bin", new Uint8Array([0xff, 0xff, 0xff]));
  await writeFuseFile(fs, "/b.txt", new Uint8Array([0xff, 0xff, 0xff]));
  await writeFuseFile(fs, "/c.py", new Uint8Array([0xff, 0xff, 0xff]));
  await writeFuseFile(fs, "/d.ts", new TextEncoder().encode("x"));
  const result = await run(["-l", "ts", "-p", "x", "--json=compact"], {}, "",
    { maxInputBytes: 1, maxFiles: 1 }, { fs });
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(result.stdout)).toMatchObject([{ file: "d.ts", text: "x" }]);
  expect(vi.mocked(readFuseFile).mock.calls.map(([, path]) => path)).toEqual(["/d.ts"]);
  expect(vi.mocked(parseCode).mock.calls).toEqual([["x", "typescript"]]);
});

it("retains explicit stdin language without filename inference", async () => {
  const result = await run(["--stdin", "-l", "ts", "-p", "x", "--json=compact"], {}, "x");
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(result.stdout)).toMatchObject([{ file: "STDIN", text: "x", language: "TypeScript" }]);
  expect(readFuseFile).not.toHaveBeenCalled();
  expect(vi.mocked(parseCode).mock.calls).toEqual([["x", "typescript"]]);
});

it.each([
  [{ maxInputBytes: 1 }, "EFBIG"],
  [{ maxFiles: 1 }, "file limit exceeded"],
  [{ maxDirectoryEntries: 2 }, "EFBIG"]
])("retains resource limits for selected source files: %j", async (limits, error) => {
  const result = await run(["-l", "ts", "-p", "x"], { "/a.ts": "x;", "/b.ts": "x;" }, "", limits);
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain(error);
});
