import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, shellValueFromBytes, toByteSource, type ShellValue } from "safe-bash-contracts";
import { createPasteCommand } from "./index.js";

for (const serial of [false, true]) {
 for (const absolute of [false, true]) {
  test(`paste reads distinct byte filenames in ${serial ? "serial" : "parallel"} mode with ${absolute ? "absolute" : "relative"} operands`, async t => {
   const fs = createMemoryFuseFileSystem();
   await mkdirFusePath(fs, "/work");
   const prefix = new TextEncoder().encode("/work/");
   const path = "/work/raw";
   await writeFuseFile(fs, path, new TextEncoder().encode("a\nb\n"));
   await writeFuseFile(fs, "/work/�", new TextEncoder().encode("x\ny\n"));
   // Model a byte-capable backend without writing native files.
   const lookup = fs.lookup;
   t.mock.method(fs, "lookup", (...[parent, name, options]: Parameters<typeof lookup>) =>
    lookup(parent, name.length === 1 && name[0] === 255 ? new TextEncoder().encode("raw") : name, options));
   const name = shellValueFromBytes(Uint8Array.from([...(absolute ? prefix : []), 255]));
   const args: ShellValue[] = [...(serial ? ["-s"] : []), "--", name, "�"];
   const values = createCommandArguments(args);
   let stdout = "", stderr = "";
   const result = await createPasteCommand().execute({
    command: "paste", args: values.args, argumentValues: values, cwd: "/work", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   });
   assert.equal(result.exitCode, 0, stderr);
   assert.equal(stdout, serial ? "a\tb\nx\ty\n" : "a\tx\nb\ty\n");
   assert.equal(stderr, "");
   assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), "a\nb\n");
   assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/�")), "x\ny\n");
  });
 }
}

// GNU coreutils 9.5: missing byte names are quoted without UTF-8 replacement.
for (const serial of [false, true]) {
 for (const locale of ["C", "C.UTF-8"]) {
  test(`paste reports a missing byte filename and preserves valid input, serial=${serial}, locale=${locale}`, async t => {
   const fs = createMemoryFuseFileSystem();
   await writeFuseFile(fs, "/rows", new TextEncoder().encode("a\nb\n"));
   await writeFuseFile(fs, "/�", new TextEncoder().encode("other\n"));
   const lookup = fs.lookup;
   t.mock.method(fs, "lookup", (...[parent, name, options]: Parameters<typeof lookup>) => {
    if (name.length === 1 && name[0] === 255) throw new FsError("ENOENT");
    return lookup(parent, name, options);
   });
   const values = createCommandArguments([...(serial ? ["-s"] : []), shellValueFromBytes(Uint8Array.of(255)), "rows"]);
   let stdout = "", stderr = "";
   const result = await createPasteCommand().execute({
    command: "paste", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: locale }, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   });
   assert.equal(result.exitCode, 1);
   assert.equal(stdout, serial ? "a\tb\n" : "");
   assert.equal(stderr, "paste: ''$'\\377': No such file or directory\n");
  });
 }
}
