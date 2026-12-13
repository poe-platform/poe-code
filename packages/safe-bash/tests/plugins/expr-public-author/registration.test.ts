import { readFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { agentCommands, CommandRegistry, createAgentCommands, createExprCommands, createMemoryFuseFileSystem, exprCommands, Shell, type AgentCommandsOptions, type CommandContext, type CommandDefinition, type InvocationCleanup, type PluginHost } from "../../../src/index.js";

const expected = JSON.parse(readFileSync(new URL("./PRE-WIRING.json", import.meta.url), "utf8")) as { names76: string[] };
function host(commands = new CommandRegistry()): PluginHost {
  return { commands, use() { throw new Error("unexpected middleware"); }, registerFileSystem() { throw new Error("unexpected filesystem"); } };
}
async function direct(definition: CommandDefinition, args: string[]) {
  const output: Uint8Array[] = [], errors: Uint8Array[] = [], cleanups: InvocationCleanup[] = [];
  const context: CommandContext = { command: "expr", args, cwd: "/", env: { LC_ALL: "C" }, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]() { throw new Error("argv-only expr must not acquire stdin"); } },
    stdout: { async write(bytes) { output.push(new Uint8Array(bytes)); } }, stderr: { async write(bytes) { errors.push(new Uint8Array(bytes)); } },
    registerCleanup(cleanup) { cleanups.push(cleanup); } };
  try { return { ...await definition.execute(context), stdout: Buffer.concat(output).toString(), stderr: Buffer.concat(errors).toString() }; }
  finally { await Promise.all(cleanups.flatMap(cleanup => [cleanup(), cleanup()])); }
}

test("public112 inventory retains frozen expr76 plus which, timeout, apply_patch, three SHA-2 commands, cmp, fmt, shuf, numfmt, truncate, XML queries, nine native compression commands, zip, unzip, csplit, pr, tsort, factor, getopt, hexdump, hd, iconv, dos2unix and unix2dos", async () => {
  assert.equal(expected.names76.length, 76); assert.equal(new Set(expected.names76).size, 76);
  const names107 = ["gh", ...expected.names76, "rgrep", "col", "colrm", "basenc", "trash-put", "trash-list", "trash-restore", "which", "stdbuf", "zgrep", "zegrep", "zfgrep", "zdiff", "zcmp", "zless", "zmore", "timeout", "apply_patch", "sha512sum", "sha384sum", "sha224sum", "cmp", "fmt", "shuf", "numfmt", "truncate", "install", "xq", "xmllint", "bzip2", "bunzip2", "bzcat", "xz", "unxz", "xzcat", "lzma", "unlzma", "lzcat", "zstd", "unzstd", "zstdcat", "zip", "unzip", "csplit", "pr", "tsort", "factor", "getopt", "hexdump", "hd", "iconv", "dos2unix", "unix2dos", "mdq", "xan", "bc", "sponge", "openssl", "ssh", "ssh-keygen", "gpg", "fd", "less", "more", "id", "whoami", "uname", "hostname", "nproc", "yes", "dd", "envsubst", "cal", "ncal", "pathchk", "getconf", "locale", "df", "sqlite3", "yq", "htmlq", "diff3", "exiftool", "unrtf", "mmdc", "op", "ffmpeg", "ffprobe", "soffice", "libreoffice", "pandoc", "ssconvert", "pdfinfo", "pdfunite", "pdfseparate", "pdffonts", "pdfdetach", "pdftotext", "pdftohtml", "pdfimages", "pdftoppm", "pdftocairo", "pdftk", "qpdf", "sips", "magick", "convert", "mogrify", "composite", "montage", "identify", "compare", "wkhtmltopdf", "csvclean", "csvcut", "csvformat", "csvgrep", "csvjoin", "csvjson", "csvlook", "csvpy", "csvsort", "csvsql", "csvstack", "csvstat", "in2csv", "sql2csv"].sort();
  assert.equal(names107.length, 204); assert.equal(new Set(names107).size, 204);
  assert.deepEqual(createAgentCommands().map(command => command.name).sort(), names107);
  const target = host(); await agentCommands().setup(target);
  assert.deepEqual(target.commands.list().map(command => command.name).sort(), names107);
  for (const name of ["getopts", "curl", "safejs", "node", "npm", "npx"]) assert.equal(target.commands.has(name), false);
});

test("expr aggregate collision preflight and top-level replacement preserve custom commands", async () => {
  const original = { name: "expr", execute: () => ({ exitCode: 23 }) }, custom = { name: "custom", execute: () => ({ exitCode: 24 }) };
  const target = host(new CommandRegistry([original, custom]));
  const registeredCustom = target.commands.get("custom"), registeredExpr = target.commands.get("expr");
  const nested = { expr: { replace: true } } as unknown as AgentCommandsOptions;
  assert.throws(() => agentCommands(nested).setup(target), /already registered: expr/u);
  assert.deepEqual(target.commands.list(), [original, custom]);
  await agentCommands({ ...nested, replace: true }).setup(target);
  assert.equal(target.commands.list().length, 205); assert.equal(target.commands.get("custom"), registeredCustom); assert.notEqual(target.commands.get("expr"), registeredExpr);
});

test("unknown nested expr regex is ignored with and without global regex", () => {
  const nested = { limits: { maxNumericDigits: 1 } };
  Object.defineProperty(nested, "regex", { enumerable: true, get() { throw new Error("nested regex must not be read"); } });
  for (const options of [{ expr: nested }, { expr: nested, regex: { workerOldGenerationMb: 48, workerStackMb: 3 } }]) assert.ok(createAgentCommands(options).some(command => command.name === "expr"));
  assert.throws(() => createAgentCommands({ expr: nested, regex: { maxWorkers: 0 } }), /regex maxWorkers/u);
});

test("standalone factories retain registration and explicit replacement", async () => {
  assert.deepEqual(createExprCommands().map(command => command.name), ["expr"]);
  const target = host(new CommandRegistry([{ name: "expr", execute: () => ({ exitCode: 23 }) }]));
  assert.throws(() => exprCommands().setup(target), /already registered/u);
  await exprCommands({ replace: true }).setup(target); assert.equal(target.commands.list().length, 1);
  assert.deepEqual(await direct(target.commands.get("expr")!, ["20", "+", "22"]), { exitCode: 0, stdout: "42\n", stderr: "" });
});

test("aggregate expr family limits reach argv-only execution", async () => {
  const definition = createAgentCommands({ expr: { limits: { maxNumericDigits: 1 } } }).find(command => command.name === "expr")!;
  const result = await direct(definition, ["22", "+", "1"]);
  assert.equal(result.exitCode, 3); assert.equal(result.stdout, ""); assert.match(result.stderr, /^expr: .*limit exceeded\n$/u);
});

test("expr actual VFS pipeline preserves redirected output", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs: fs }).use(agentCommands());
  try {
    const result = await shell.exec("expr 20 + 22 > /answer; cat /answer");
    assert.equal(result.exitCode, 0); assert.equal(result.stdout, "42\n"); assert.equal(result.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/answer")).toString(), "42\n");
  } finally { await shell.dispose(); }
});
