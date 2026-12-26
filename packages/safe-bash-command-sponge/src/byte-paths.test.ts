import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, toByteSource } from "safe-bash-contracts";
import { createSpongeCommand } from "./index.js";

// Encode components losslessly over the UTF-8-only memory backend.
function fixture(): FuseFileSystem {
  const memory = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
    mkdir: (parent, name, options) => memory.mkdir!(parent, key(name), options),
    publish: (parent, name, source, options) => memory.publish!(parent, key(name), source, options),
  };
  delete fs.getpath;
  delete fs.statChild;
  delete fs.statChildren;
  return fs;
}

// Recorded moreutils 0.69 expectations: preserve the exact filename and its
// distinct replacement-character neighbor. No native process is needed.
for (const name of [Buffer.from([120, 255]), Buffer.from([120, 254]), Buffer.from("ascii"), Buffer.from("xé")]) {
  for (const neighbor of [false, true]) for (const publish of [false, true]) for (const append of [false, true]) {
    test(`sponge preserves ${name.toString("hex")} (neighbor=${neighbor}, publish=${publish}, append=${append})`, async t => {
      const fs = fixture();
      t.after(() => fs.destroy());
      await mkdirFusePath(fs, "/work");
      const target = new BytePath(Buffer.concat([Buffer.from("/work/"), name]));
      await writeFuseFile(fs, target, Buffer.from("original\n"));
      if (neighbor) await writeFuseFile(fs, "/work/x�", Buffer.from("unicode\n"));
      assert.equal(Buffer.from(await readFuseFile(fs, target)).toString(), "original\n");
      let publications = 0;
      const originalPublish = fs.publish!;
      if (publish) fs.publish = (...args) => { publications++; return originalPublish(...args); };
      else delete fs.publish;
      // Exercise both relative and absolute operands, with options and --.
      const operand = append ? target.bytes() : name;
      const values = createCommandArguments([...(append ? ["-a"] : []), "--", shellValueFromBytes(operand)]);
      let stdout = "", stderr = "";
      const result = await createSpongeCommand().execute({
        command: "sponge", args: values.args, argumentValues: values, cwd: "/work", env: {}, fs,
        stdin: toByteSource("payload\n"), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
        stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
      });
      assert.deepEqual([result.exitCode, stdout, stderr], [0, "", ""]);
      assert.equal(Buffer.from(await readFuseFile(fs, target)).toString(), append ? "original\npayload\n" : "payload\n");
      if (neighbor) assert.equal(Buffer.from(await readFuseFile(fs, "/work/x�")).toString(), "unicode\n");
      else await assert.rejects(statFusePath(fs, "/work/x�"), { code: "ENOENT" });
      assert.equal(publications, publish ? 1 : 0);
    });
  }
}
