import {readFileSync} from "node:fs";
import {dirname} from "node:path";
import {expect, it} from "vitest";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import {createPandocCommand} from "./command.js";

// Keep CLI/filter wiring and representative library cases here. lua-native.test.ts
// and lua-machine.test.ts cover interpreter semantics; lua-storage.test.ts covers I/O.

const fixtures = JSON.parse(readFileSync(new URL("./fixtures/pandoc-lua-filters.json", import.meta.url), "utf8")) as {id: string; flags: string[]; script: string | number[]; path?: string; cwd?: string; status: number; stdout?: string; stderr?: string}[];

it.for([
  "long", "short", "equals",
  "attached", "relative", "missing",
  "malformed", "runtime-error", "closure",
  "generic-loop", "metatable", "returned-filter-list",
  "inline-fallback", "list-callback", "block-callback",
  "pandoc-callback", "walk", "format",
  "list-splice", "nil-keeps-original", "empty-removes",
  "ordered-paths", "pattern-utf8-offset", "operand-long-missing",
  "operand-short-missing", "operand-long-equals-empty", "operand-short-equals-empty",
  "operand-long-empty", "operand-short-empty", "operand-long-option-operand",
  "operand-short-option-operand", "operand-long-equals-option", "operand-short-equals-option",
  "operand-short-attached-option", "operand-short-equals-path", "bytes-raw-source",
  "numeric-tags", "math-reset", "goto-closed-upvalues",
  "key-float-tag", "next-delete-pandoc-attributes", "next-delete-pandoc-metadata",
  "error-no-value", "error-float", "error-binary",
  "table-frames-sort-level4", "source-name-plain-short", "source-name-plain-unicode",
  "source-name-file-short", "source-name-file-long", "source-name-literal-short",
  "source-name-relative", "source-name-working-directory", "source-name-relative-success",
  "source-name-relative-missing", "filter-path-missing-directory", "filter-path-non-directory",
  "filter-path-trailing-slash", "filter-path-trailing-dot", "filter-path-existing-directory",
  "filter-path-parent-directory", "filter-path-absolute-missing-directory", "filter-path-absolute-trailing-slash",
  "lua-dump-presence", "lua-lexer-unicode-ascii", "lua-lexer-unicode-no-close",
])("preserves TypeScript Lua CLI/filter behavior: %s", async (id, {signal, onTestFinished}) => {
  const fixture = fixtures.find(fixture => fixture.id === id)!;
  const expectedStdout = fixture.stdout ?? "A\n";
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const encode = (text: string) => new TextEncoder().encode(text);
  const path = fixture.path ?? "/upper.lua", cwd = fixture.cwd ?? "/";
  await mkdirFusePath(fs, dirname(path), {recursive: true});
  await mkdirFusePath(fs, cwd, {recursive: true});
  await writeFuseFile(fs, "/a.md", encode("a"));
  await writeFuseFile(fs, path, typeof fixture.script === "string" ? encode(fixture.script) : Uint8Array.from(fixture.script));
  // Both routes use the same interpreter; retain file publication and error controls.
  const outputs = ["long", "source-name-relative-success", "missing", "malformed", "runtime-error", "error-float", "source-name-working-directory"].includes(fixture.id) ? [[], ["-o", "/saved"]] : [[]];
  for (const output of outputs) {
    await writeFuseFile(fs, "/saved", encode("KEEP"));
    let stdout = "", stderr = "";
    const result = await createPandocCommand().execute({
      command: "pandoc", args: ["-f", "markdown", "-t", "plain", "/a.md", ...output, ...fixture.flags],
      cwd, env: {}, fs, signal,
      stdin: (async function* () {})(),
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    const status = fixture.status;
    expect(result.exitCode, stderr).toBe(status);
    expect(stderr).toBe(fixture.stderr ?? "");
    expect(stdout).toBe(status === 0 && output.length === 0 ? expectedStdout : "");
    expect(new TextDecoder().decode(await readFuseFile(fs, "/saved"))).toBe(status === 0 && output.length > 0 ? expectedStdout : "KEEP");
  }
});
