import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes } from "safe-bash-contracts";
import { createTreeCommand } from "./index.js";

// Recorded tree 2.2.1 output: raw FF/FE names must remain distinct from U+FFFD.
const cases = [
  ["C", "-P", "78ff", "d\n`-- x\\377\n"],
  ["C", "-I", "78ff", "d\n|-- ascii\n|-- x\\357\\277\\275\n|-- x\\376\n`-- \\303\\251\n"],
  ["C", "-P", "78fe", "d\n`-- x\\376\n"],
  ["C", "-I", "78fe", "d\n|-- ascii\n|-- x\\357\\277\\275\n|-- x\\377\n`-- \\303\\251\n"],
  ["C", "-P", "78efbfbd", "d\n`-- x\\357\\277\\275\n"],
  ["C", "-I", "78efbfbd", "d\n|-- ascii\n|-- x\\376\n|-- x\\377\n`-- \\303\\251\n"],
  ["C", "-P", "6173636969", "d\n`-- ascii\n"],
  ["C", "-I", "6173636969", "d\n|-- x\\357\\277\\275\n|-- x\\376\n|-- x\\377\n`-- \\303\\251\n"],
  ["C", "-P", "c3a9", "d\n`-- \\303\\251\n"],
  ["C", "-I", "c3a9", "d\n|-- ascii\n|-- x\\357\\277\\275\n|-- x\\376\n`-- x\\377\n"],
  ["C.UTF-8", "-P", "78ff", "d\n`-- x\\377\n"],
  ["C.UTF-8", "-I", "78ff", "d\n|-- ascii\n|-- x�\n|-- x\\376\n`-- é\n"],
  ["C.UTF-8", "-P", "78fe", "d\n`-- x\\376\n"],
  ["C.UTF-8", "-I", "78fe", "d\n|-- ascii\n|-- x�\n|-- x\\377\n`-- é\n"],
  ["C.UTF-8", "-P", "78efbfbd", "d\n`-- x�\n"],
  ["C.UTF-8", "-I", "78efbfbd", "d\n|-- ascii\n|-- x\\376\n|-- x\\377\n`-- é\n"],
  ["C.UTF-8", "-P", "6173636969", "d\n`-- ascii\n"],
  ["C.UTF-8", "-I", "6173636969", "d\n|-- x�\n|-- x\\376\n|-- x\\377\n`-- é\n"],
  ["C.UTF-8", "-P", "c3a9", "d\n`-- é\n"],
  ["C.UTF-8", "-I", "c3a9", "d\n|-- ascii\n|-- x�\n|-- x\\376\n`-- x\\377\n"],
] as const;

for (const [locale, flag, hex, expected] of cases) {
  for (const form of ["separate", "attached", "grouped"] as const) {
    test(`tree ${locale} ${flag} ${hex} (${form}) preserves pattern bytes`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await mkdirFusePath(fs, "/d");
      const names = ["78ff", "78fe", "78efbfbd", "6173636969", "c3a9"];
      for (const name of names) await writeFuseFile(fs, `/d/${name}`, new Uint8Array());
      const directory = await fs.lookup(fs.root, Buffer.from("d"));
      const lookup = fs.lookup.bind(fs), readdir = fs.readdir.bind(fs);
      // Reversible byte names on the string-backed memory filesystem.
      fs.lookup = (parent, name, options) => lookup(parent,
        parent === directory.ino ? Buffer.from(Buffer.from(name).toString("hex")) : name, options);
      fs.readdir = async (...args) => {
        const page = await readdir(...args);
        return { ...page, entries: page.entries.map(entry => ({ ...entry,
          name: Buffer.from(Buffer.from(entry.name).toString(), "hex") })) };
      };
      const pattern = Buffer.from(hex, "hex");
      const args = createCommandArguments(["--charset=ASCII", "--noreport",
        ...(form === "separate" ? [flag, pattern]
          : [Buffer.concat([Buffer.from(form === "grouped" ? `-a${flag.slice(1)}` : flag), pattern])]), "d"]
        .map(value => typeof value === "string" ? value : shellValueFromBytes(value)));
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const maxArgumentBytes = args.values.reduce((total, _, index) => total + args.bytes(index)!.length, 0);
      const result = await createTreeCommand({ limits: { maxArgumentBytes } }).execute({ command: "tree", args: args.args, argumentValues: args,
        fs, cwd: "/", env: { LC_ALL: locale, TZ: "UTC" }, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
      assert.deepEqual({ ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) },
        { exitCode: 0, stdout: Buffer.from(expected), stderr: Buffer.alloc(0) });
    });
  }
}
