import assert from "node:assert/strict";
import { createMemoryFileSystem } from "../../../src/fs/memory/index.js";
import { type ByteSource, type CommandContext, toByteSource } from "../../../src/contracts/index.js";
import type { FileSystem } from "@poe-code/safe-fs/runtime-core";
import { createTableTextCommands, type TableTextCommandsOptions } from "../../../src/commands/table-text/index.js";
import type { TableCase } from "./cases.js";

export async function runTable(fixture: TableCase, options: TableTextCommandsOptions = {}, overrides: Partial<CommandContext> = {}, chunkBytes = 7) {
  const fs: FileSystem = overrides.fs ?? createMemoryFileSystem();
  await fs.mkdir("/work", { recursive: true });
  for (const [name, hex] of Object.entries(fixture.files)) await fs.writeFile(`/work/${name}`, Buffer.from(hex, "hex"));
  const stdin = Buffer.from(fixture.stdinHex, "hex");
  const source: ByteSource = (async function* () {
    for (let offset = 0; offset < stdin.length; offset += chunkBytes) yield stdin.subarray(offset, offset + chunkBytes);
  })();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context: CommandContext = {
    command: fixture.command, args: fixture.args, fs, cwd: "/work", env: { LC_ALL: "C" },
    stdin: source, signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, ...overrides,
  };
  const result = await createTableTextCommands(options).find(command => command.name === fixture.command)!.execute(context);
  return { ...result, stdoutHex: Buffer.concat(stdout).toString("hex"), stderr: Buffer.concat(stderr).toString(), fs };
}

export function fixture(command: TableCase["command"], args: readonly string[], files: Record<string, string> = {}, stdin = ""): TableCase {
  return { name: "contract", command, args, files: Object.fromEntries(Object.entries(files).map(([name, text]) => [name, Buffer.from(text).toString("hex")])), stdinHex: Buffer.from(stdin).toString("hex") };
}

export { toByteSource };

// Historical GNU captures stay intact; issue 814 defines these current paste results.
export function currentPasteStdout(fixture: TableCase, capturedStdoutHex: string): string | undefined {
  if (fixture.name === 'paste: serial delimiters "é"') return Buffer.from("1é2\naébéc\n").toString("hex");
  if (fixture.name === 'paste: parallel delimiters "é"') return Buffer.from("1éaé1\n2ébé2\nécé\n").toString("hex");
  if (fixture.name === "paste: seed 21") {
    assert.equal(fixture.files.right, "");
    return Buffer.from(",_,_a,a_b,c_c,c_d,d_z,z\n,_,_a,a_b,c_c,c_d,d_z,z\n").toString("hex");
  }
  if (fixture.name.startsWith("paste: serial stdin ")) return fixture.stdinHex ? capturedStdoutHex.slice(0, -2) : "";
  return undefined;
}
