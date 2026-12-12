import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { build } from "esbuild";
import ts from "typescript";

const directory = fileURLToPath(new URL("../packages/safe-bash/", import.meta.url));

it("typechecks command consumers using the built package and installed dependencies", () => {
  const consumers = new Map<string, string>([
    ...["find", "xq", "html-to-markdown", "sed", "csvcut"].map(name => [
      path.join(directory, `${name}-consumer.mts`),
      readFileSync(new URL(`./fixtures/safe-packages-${name}-types.mts`, import.meta.url), "utf8")
    ] as [string, string]),
    [path.join(directory, "dos2unix-consumer.mts"), 'import { createDos2unixCommand, createUnix2dosCommand, createDos2unixCommands, createLineEndingCommands, dos2unixCommands, lineEndingCommands, type Dos2unixCommandsOptions, type Dos2unixLimits, type LineEndingCommandsOptions, type LineEndingLimits } from "@poe-platform/safe-bash/commands/line-endings"; import type { CommandDefinition } from "@poe-platform/safe-bash/contracts/command"; const limits: Partial<Dos2unixLimits & LineEndingLimits> = { maxInputBytes: 1024 }; const options: Dos2unixCommandsOptions & LineEndingCommandsOptions = { limits }; const commands: CommandDefinition[] = [createDos2unixCommand(options), createUnix2dosCommand(options)]; const collection: typeof createDos2unixCommands = createLineEndingCommands; const plugin: typeof dos2unixCommands = lineEndingCommands; void [commands, collection(options), plugin(options)];'],
    [path.join(directory, "mdq-consumer.mts"), 'import { createMdqCommand, createMdqCommands, mdq, mdqCommands, type MdqCommandsOptions, type MdqLimits, type MdqRunOptions, type MdqResult } from "@poe-platform/safe-bash/commands/mdq"; import type { CommandContext, CommandDefinition } from "@poe-platform/safe-bash/contracts/command"; const limits: MdqLimits = { inputBytes: 1024 }; const commandOptions: MdqCommandsOptions = { limits }; const options: MdqRunOptions = { selectors: "# Title", files: ["/document.md"], output: "json", limits }; const command: CommandDefinition = createMdqCommand(commandOptions); const commands: readonly CommandDefinition[] = createMdqCommands(commandOptions); async function invoke(context: CommandContext): Promise<MdqResult> { return mdq(context, options); } void command; void commands; void invoke; void mdqCommands(commandOptions);'],
  ]);
  const options = { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022,
    strict: true, exactOptionalPropertyTypes: true, noEmit: true, skipDefaultLibCheck: true,
    types: [], customConditions: ["browser"] };
  const host = ts.createCompilerHost(options);
  const read = host.readFile;
  const exists = host.fileExists;
  host.readFile = filename => consumers.get(filename) ?? read(filename);
  host.fileExists = filename => consumers.has(filename) || exists(filename);
  host.getSourceFile = (filename, languageVersion) => {
    const source = host.readFile(filename);
    return source === undefined ? undefined : ts.createSourceFile(filename, source, languageVersion);
  };
  const program = ts.createProgram([...consumers.keys()], options, host);
  expect(ts.getPreEmitDiagnostics(program).map(diagnostic =>
    `${diagnostic.file?.fileName ?? "compiler"}:${diagnostic.start ?? 0}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`
  )).toEqual([]);
});

it("executes wget through the built portable package", async () => {
  const consumer = await build({
    stdin: { contents: readFileSync(new URL("./fixtures/safe-packages-wget.mjs", import.meta.url), "utf8"), resolveDir: directory },
    bundle: true, write: false, platform: "browser", format: "esm", target: "es2022", metafile: true
  });
  expect(Object.values(consumer.metafile!.outputs).flatMap(output => output.imports)).toEqual([]);
  await import("data:text/javascript;base64," + Buffer.from(consumer.outputFiles[0]!.text).toString("base64"));
});

it("executes standalone command consumers through the built portable package without Buffer", async () => {
  const commands = ["private-command", "sed", "expr", "html-to-markdown", "find", "xq"];
  const consumer = await build({
    entryPoints: commands.map(command => `./safe-packages-${command}.mjs`),
    outdir: "/memory/consumers",
    bundle: true, write: false, platform: "browser", format: "cjs", target: "es2022", metafile: true,
    plugins: [{ name: "consumer-fixtures", setup(builder) {
      builder.onResolve({ filter: /^\.\/safe-packages-/ }, args => ({
        path: fileURLToPath(new URL("./fixtures/" + args.path.slice(2), import.meta.url)), namespace: "fixture"
      }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({
        contents: readFileSync(args.path, "utf8"), resolveDir: directory
      }));
    } }]
  });
  expect(Object.values(consumer.metafile!.outputs).flatMap(output => output.imports)).toEqual([]);
  for (const command of commands) {
    const output = consumer.outputFiles.find(file => path.basename(file.path) === `safe-packages-${command}.js`)!;
    const sandbox = createContext({ URL, atob, btoa, TextEncoder, TextDecoder, TypeError,
      Uint8Array, ArrayBuffer, TransformStream, ReadableStream, WritableStream,
      AbortController, AbortSignal, setTimeout, clearTimeout, queueMicrotask,
      structuredClone, crypto: globalThis.crypto, performance });
    await runInContext(`(async () => { const module = { exports: {} }; ${output.text}; await module.exports.verification; })()`, sandbox);
  }
});

it("executes mdq Markdown and typed JSON queries through the built portable package", async () => {
  const consumer = await build({ stdin: { contents: `
    import { Shell } from "@poe-platform/safe-bash";
    import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-platform/safe-fs/core";
    import { mdq, mdqCommands } from "@poe-platform/safe-bash/commands/mdq";
    export async function run() {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/SPEC.md", new TextEncoder().encode("# Authentication\\n\\nUse tokens.\\n\\n## Token expiry\\n\\nOne hour.\\n"));
      const shell = new Shell({ fs }).use(mdqCommands());
      shell.commands.register({ name: "sdk-mdq", execute: context => mdq(context, { selectors: "# Authentication | # Token expiry", files: ["/SPEC.md"], output: "json" }) });
      try { return [await shell.exec("mdq '# Authentication | # Token expiry' < /SPEC.md"), await shell.exec("sdk-mdq")]; }
      finally { await shell.dispose(); await fs.destroy(); }
    }
  `, resolveDir: directory }, bundle: true, write: false, platform: "browser", format: "cjs", target: "es2022" });
  const sandbox = createContext({ TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, TransformStream, ReadableStream, WritableStream,
    AbortController, AbortSignal, setTimeout, clearTimeout, queueMicrotask, structuredClone, atob, btoa, crypto: globalThis.crypto, performance });
  const result = await runInContext(`(async () => { const module = { exports: {} }; ${consumer.outputFiles[0]!.text}; return module.exports.run(); })()`, sandbox);
  expect(result).toMatchObject([
    { exitCode: 0, stdout: "## Token expiry\n\nOne hour.\n", stderr: "" },
    { exitCode: 0, stdout: '{"items":[{"section":{"depth":2,"title":"Token expiry","body":[{"paragraph":"One hour."}]}}]}', stderr: "" },
  ]);
});
