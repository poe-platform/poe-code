import { expect, it } from "vitest";
import { BytePath, createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { createSsconvertCommand } from "./commands.js";
import { csvFormat } from "./formats/csv.js";

const encode = (text: string) => new TextEncoder().encode(text);

// SafeFS's FUSE contract accepts non-NUL filename bytes. Adapt only names for
// its UTF-8 memory backend; conversion, retained input and publication are real.
it.each([255, 254, "é"])("converts exact filename bytes (%s) without touching the replacement name", async name => {
  const memory = createMemoryFuseFileSystem();
  const key = (bytes: Uint8Array) => encode(Buffer.from(bytes).toString("hex"));
  const fs = { ...memory,
    lookup: ((parent, name, options) => memory.lookup(parent, key(name), options)) as typeof memory.lookup,
    create: ((parent, name, options) => memory.create!(parent, key(name), options)) as NonNullable<typeof memory.create>,
    publish: ((parent, name, source, options) => memory.publish!(parent, key(name), source, options)) as NonNullable<typeof memory.publish>
  };
  const bytes = typeof name === "number" ? [name] : [...encode(name)];
  const input = Uint8Array.of(...bytes, ...encode(".csv"));
  const output = Uint8Array.of(...bytes, ...encode("-out.csv"));
  const content = encode("name,value\nitem,42\n");
  await writeFuseFile(fs, new BytePath(Uint8Array.of(47, ...input)), content);
  await writeFuseFile(fs, "/�.csv", encode("keep\n"));
  let stdout = "", stderr = "";
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const argumentValues = createCommandArguments([shellValueFromBytes(input), shellValueFromBytes(output)]);
    const result = await createSsconvertCommand({ formats: [csvFormat] }).execute({
      command: "ssconvert", args: argumentValues.args, argumentValues, fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      registerCleanup(close) { cleanups.push(close); }
    });
    expect({ exitCode: result.exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(await readFuseFile(fs, new BytePath(Uint8Array.of(47, ...output)))).toEqual(content);
    expect(await readFuseFile(fs, new BytePath(Uint8Array.of(47, ...input)))).toEqual(content);
    expect(await readFuseFile(fs, "/�.csv")).toEqual(encode("keep\n"));
  } finally { for (const close of cleanups.reverse()) await close(); await memory.destroy(); }
});
