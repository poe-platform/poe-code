import { expect, it } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { build } from "esbuild";
import { createDos2unixCommand, createUnix2dosCommand, createDos2unixCommands, dos2unixCommands } from "safe-bash-command-dos2unix";
import * as unix2dos from "safe-bash-command-unix2dos";
import { createCommandArguments, CommandArgumentIdentityError } from "@poe-platform/safe-bash/contracts";
import { createDos2unixCommand as createPublicDos2unixCommand, lineEndingCommands } from "@poe-platform/safe-bash/commands/line-endings";
import { Shell } from "@poe-platform/safe-bash/shell";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, statFusePath, readFuseDirectory } from "@poe-code/safe-fs/core";

it("retains factory exports when public browser entries share an external command runtime", async () => {
  const adapter = "@poe-platform/safe-bash/commands/line-endings";
  const runtimes: Record<string, unknown> = {
    "safe-bash-command-dos2unix": { createDos2unixCommand, createUnix2dosCommand, createDos2unixCommands, dos2unixCommands },
    "safe-bash-command-unix2dos": unix2dos
  };
  const outputs = await build({
    entryPoints: { commands: "commands-fixture", aggregate: "aggregate-fixture" },
    outdir: "/memory", bundle: true, splitting: true, write: false, format: "esm", platform: "browser",
    external: Object.keys(runtimes),
    plugins: [{ name: "aggregate-fixture", setup(builder) {
      builder.onResolve({ filter: /^(commands|aggregate)-fixture$/ }, args => ({ path: args.path, namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({
        contents: args.path === "commands-fixture" ? `export * from ${JSON.stringify(adapter)};`
          : `import * as api from ${JSON.stringify(adapter)}; export { api };`,
        resolveDir: fileURLToPath(new URL("../", import.meta.url)),
      }));
    } }],
  });
  const modules = new Map(outputs.outputFiles.map(output => [output.path, output.text]));
  const consumer = await build({
    stdin: {
      contents: `import { createDos2unixCommand, createUnix2dosCommand, createDos2unixCommands, dos2unixCommands, createLineEndingCommands, lineEndingCommands } from "/memory/commands.js";
import { api } from "/memory/aggregate.js";
export const names = [createDos2unixCommand().name, createUnix2dosCommand().name];
export const same = createDos2unixCommand === api.createDos2unixCommand && createUnix2dosCommand === api.createUnix2dosCommand && createDos2unixCommands === createLineEndingCommands && dos2unixCommands === lineEndingCommands;`,
      resolveDir: "/memory",
    },
    bundle: true, write: false, format: "cjs", platform: "browser", external: Object.keys(runtimes),
    plugins: [{ name: "memory-public-entries", setup(builder) {
      builder.onResolve({ filter: /^[./]/ }, args => ({ path: path.resolve(args.resolveDir, args.path), namespace: "memory" }));
      builder.onLoad({ filter: /.*/, namespace: "memory" }, args => ({
        contents: modules.get(args.path), resolveDir: path.dirname(args.path),
      }));
    } }],
  });
  const sandbox = createContext({ TextEncoder, TextDecoder, AbortController, AbortSignal, require(specifier: string) {
    expect(Object.hasOwn(runtimes, specifier)).toBe(true);
    return runtimes[specifier];
  } });
  const result = runInContext(`(() => { const module = { exports: {} }; ${consumer.outputFiles[0]!.text}; return module.exports; })()`, sandbox);
  expect(result).toEqual({ names: ["dos2unix", "unix2dos"], same: true });
});

it("runs both directions through saved scripts and pipes while preserving BOM paths and metadata", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/\ufeffinput", Uint8Array.of(239, 187, 191, 65, 13, 10, 66, 10), { mode: 0o640 });
  await writeFuseFile(fs, "/script.sh", new TextEncoder().encode('dos2unix -q -b -k "$1"; unix2dos -q -b -n "$1" /out; dos2unix -q -b -O /out | unix2dos -b\n'));
  const before = await statFusePath(fs, "/\ufeffinput");
  const shell = new Shell({ fs: fs }).use(lineEndingCommands());
  try {
    const result = await shell.exec("sh /script.sh $'\\ufeffinput'");
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect([...result.stdoutBytes]).toEqual([239, 187, 191, 65, 13, 10, 66, 13, 10]);
    expect([...await readFuseFile(fs, "/\ufeffinput")]).toEqual([239, 187, 191, 65, 10, 66, 10]);
    const after = await statFusePath(fs, "/\ufeffinput");
    expect(after.mode).toBe(before.mode);
    expect(after.mtimeNs).toBe(before.mtimeNs / 1000000000n * 1000000000n);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder("utf-8", { ignoreBOM: true }).decode(entry.name)).sort()).toEqual(["out", "script.sh", "\ufeffinput"]);
    expect(() => shell.commands.register(createDos2unixCommand())).toThrow("already registered");
    shell.use(lineEndingCommands({ replace: true, limits: { maxInputBytes: 1 } }));
    expect(await shell.exec("dos2unix", { stdin: "AB" })).toMatchObject({ exitCode: 1, stderr: "dos2unix: input bytes limit exceeded\n" });
  } finally { await shell.dispose(); }
});

it("rejects invalid byte paths and preserves the canonical argument identity error", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/\ufffd", Uint8Array.of(65, 13, 10));
  const shell = new Shell({ fs: fs }).use(lineEndingCommands());
  try {
    for (const byte of ["ff", "fe"]) {
      expect(await shell.exec(`dos2unix $'\\x${byte}'`)).toMatchObject({ exitCode: 1, stderr: "dos2unix: arguments must be valid UTF-8 paths\n" });
    }
    expect([...await readFuseFile(fs, "/\ufffd")]).toEqual([65, 13, 10]);
  } finally { await shell.dispose(); }
  const carrier = createCommandArguments([]);
  await expect(createPublicDos2unixCommand().execute({
    command: "dos2unix", args: [], argumentValues: carrier, fs: fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() {} }, stderr: { async write() {} },
  })).rejects.toBeInstanceOf(CommandArgumentIdentityError);
});
