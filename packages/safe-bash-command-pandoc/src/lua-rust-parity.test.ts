import {readFileSync} from "node:fs";
import {dirname} from "node:path";
import {expect, it, onTestFinished, vi} from "vitest";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import {createPandocCommand} from "./command.js";
import runtime from "./fengari.generated.js";

// This suite checks Lua semantics; lua-storage.test.ts covers paged I/O.
vi.mock("safe-bash-io-engine/storage", async importOriginal => {
  const actual = await importOriginal<typeof import("safe-bash-io-engine/storage")>();
  return { ...actual, PagedStorage: class {
    private bytes = new Uint8Array(16384);
    private end = 8;
    constructor(private readonly context: ConstructorParameters<typeof actual.PagedStorage>[0]) {}
    allocate(length: number): number {
      this.context.signal.throwIfAborted();
      const offset = this.end;
      this.end += length;
      if (this.end > this.bytes.length) {
        const bytes = new Uint8Array(Math.max(this.end, this.bytes.length * 2));
        bytes.set(this.bytes);
        this.bytes = bytes;
      }
      return offset;
    }
    async write(offset: number, bytes: Uint8Array): Promise<void> {
      this.context.signal.throwIfAborted();
      this.bytes.set(bytes, offset);
    }
    async read(offset: number, length: number): Promise<Uint8Array> {
      this.context.signal.throwIfAborted();
      return this.bytes.slice(offset, offset + length);
    }
    async append(bytes: Uint8Array): Promise<number> {
      const offset = this.allocate(bytes.length);
      await this.write(offset, bytes);
      return offset;
    }
    async prepare(): Promise<void> { this.context.signal.throwIfAborted(); }
    async close(): Promise<void> { this.bytes = new Uint8Array(); }
  } };
});

const fixtures = JSON.parse(readFileSync(new URL("./fixtures/pandoc-lua-filters.json", import.meta.url), "utf8")) as {id: string; flags: string[]; script: string | number[]; path?: string; cwd?: string; status: number; bufferedStatus?: number; stdout?: string; bufferedStdout?: string; stderr?: string; bufferedStderr?: string}[];

it.each(fixtures)("preserves TypeScript Lua behavior: $id", async (fixture) => {
  let expectedStdout = fixture.stdout ?? "A\n";
  if (fixture.id === "radix-generic-rounding") {
    // Generic-radix parseInt rounding is host-dependent. Compare against Fengari
    // on this host rather than the engine that recorded the shared Rust fixture.
    const compiler = runtime as typeof import("fengari"), state = compiler.lauxlib.luaL_newstate();
    try {
      for (const [name, open] of [["_G", compiler.lualib.luaopen_base], ["table", compiler.lualib.luaopen_table]] as const) {
        compiler.lauxlib.luaL_requiref(state, new TextEncoder().encode(name), open, true);
        compiler.lua.lua_pop(state, 1);
      }
      const source = new TextEncoder().encode(`pandoc = { Str = function(text) return text end }\n${fixture.script}\nreturn Str({text="a"})`);
      expect(compiler.lauxlib.luaL_loadbuffer(state, source, source.length, new TextEncoder().encode(fixture.id))).toBe(compiler.lua.LUA_OK);
      expect(compiler.lua.lua_pcall(state, 0, 1, 0)).toBe(compiler.lua.LUA_OK);
      expectedStdout = new TextDecoder().decode(compiler.lua.lua_tolstring(state, -1)!) + "\n";
    } finally { compiler.lua.lua_close(state); }
  }
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const encode = (text: string) => new TextEncoder().encode(text);
  const path = fixture.path ?? "/upper.lua", cwd = fixture.cwd ?? "/";
  await mkdirFusePath(fs, dirname(path), {recursive: true});
  await mkdirFusePath(fs, cwd, {recursive: true});
  await writeFuseFile(fs, "/a.md", encode("a"));
  await writeFuseFile(fs, path, typeof fixture.script === "string" ? encode(fixture.script) : Uint8Array.from(fixture.script));
  // Both command output routes now use the retained Lua interpreter.
  for (const output of [[], ["-o", "/saved"]]) {
    await writeFuseFile(fs, "/saved", encode("KEEP"));
    let stdout = "", stderr = "";
    const result = await createPandocCommand().execute({
      command: "pandoc", args: ["-f", "markdown", "-t", "plain", "/a.md", ...output, ...fixture.flags],
      cwd, env: {}, fs, signal: new AbortController().signal,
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
