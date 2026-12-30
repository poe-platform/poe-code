import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, mkdirFusePath, registerFuseIdentity, resolveFuseIdentity, setattrFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/index.js";
import { predicateCommands } from "../../src/commands/predicates.js";

async function fixture() {
  const memory = createMemoryFuseFileSystem();
  // Encode directory keys only at the provider boundary, keeping arbitrary bytes distinct.
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    get metadataRevision() { return memory.metadataRevision; },
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
    mkdir: (parent, name, mode, options) => memory.mkdir!(parent, key(name), mode, options),
    link: (ino, parent, name, options) => memory.link!(ino, parent, key(name), options),
    symlink: (parent, name, target, options) => memory.symlink!(parent, key(name), target, options),
  };
  delete fs.getpath;
  delete fs.statChild;
  delete fs.statChildren;
  registerFuseIdentity(fs, (ino, options) => resolveFuseIdentity(memory, ino, options));
  await mkdirFusePath(fs, "/work");
  const shell = new Shell({ fs, cwd: "/work" });
  for (const command of predicateCommands()) shell.register(command);
  return { fs, shell };
}

for (const [command, closing] of [["test", ""], ["builtin test", ""], ["command test", ""], ["'['", "]"], ["builtin '['", "]"], ["[[", "]]"]] as const) {
  test(`${command} preserves file operand bytes in literals and quoted variables`, async t => {
    const { fs, shell } = await fixture();
    t.after(async () => { await shell.dispose(); await fs.destroy?.(); });
    const raw = new BytePath(Uint8Array.of(...Buffer.from("/work/"), 255));
    await writeFuseFile(fs, raw, Buffer.from("raw"));
    await mkdirFusePath(fs, "/work/�");
    await mkdirFusePath(fs, new BytePath(Uint8Array.of(...Buffer.from("/work/"), 254)));
    await writeFuseFile(fs, "/work/old", Buffer.from("old"));
    await writeFuseFile(fs, "/work/new", Buffer.from("new"));
    await setattrFusePath(fs, raw, { mtimeNs: 20n, atimeNs: 10n, mode: 0o700 });
    await setattrFusePath(fs, "/work/�", { mtimeNs: 0n });
    await setattrFusePath(fs, "/work/old", { mtimeNs: 10n });
    await setattrFusePath(fs, "/work/new", { mtimeNs: 30n });
    await linkFusePath(fs, raw, "/work/alias");
    await symlinkFusePath(fs, "alias", "/work/link");
    await symlinkFusePath(fs, "missing", new BytePath(Uint8Array.of(...Buffer.from("/work/link"), 255)));
    for (const name of ["ascii", "é"]) await writeFuseFile(fs, `/work/${name}`, Buffer.from(name));
    for (const variable of [false, true]) {
      const operand = variable ? '"$name"' : "$'\\xff'";
      for (const [expression, status] of [
        [`-e ${operand}`, 0], [`-f ${operand}`, 0], [`-s ${operand}`, 0], [`-d ${operand}`, 1],
        [`-r ${operand}`, 0], [`-w ${operand}`, 0], [`-x ${operand}`, 0], [`-N ${operand}`, 0],
        [`${operand} -nt old`, 0], [`old -ot ${operand}`, 0],
        [`${operand} -ot new`, 0], [`new -nt ${operand}`, 0],
        [`${operand} -ot old`, 1], [`old -nt ${operand}`, 1],
        [`${operand} -ef alias`, 0], [`alias -ef ${operand}`, 0],
        [`${operand} -ef link`, 0], [`link -ef ${operand}`, 0],
        [`${operand} -ef /dev/fd/3`, 0], [`/dev/fd/3 -ef ${operand}`, 0],
        [`${operand} -ef /dev/stdin`, 0], [`/dev/stdin -ef ${operand}`, 0],
        ["-f $'\\xc3'", 1], ["-e $'\\xc3'", 1],
        ["-d $'\\xfe'", 0], ["-f $'\\xfe'", 1],
        ["-L $'link\\xff'", 0], ["-e $'link\\xff'", 1],
        ["-f link", 0], ["-L link", 0], ["-f ascii", 0], ["-f é", 0],
        ["-e ''", 1], [`${operand} -nt ''`, 0], [`'' -ot ${operand}`, 0],
        [`${operand} -ef ''`, 1], [`'' -ef ${operand}`, 1],
      ] as const) {
        const source = `name=$'\\xff'; exec 3<"$name" 0<&3; ${command} ${expression} ${closing}`;
        const result = await shell.exec(source);
        assert.equal(result.stderr, "", source);
        assert.equal(result.exitCode, status, source);
      }
    }
  });
}

test("conditional metadata reuses byte paths without merging replacement-character collisions", async t => {
  const { fs, shell } = await fixture();
  t.after(async () => { await shell.dispose(); await fs.destroy?.(); });
  const directory = new BytePath(Uint8Array.of(47, 119, 111, 114, 107, 47, 255));
  await mkdirFusePath(fs, directory);
  await writeFuseFile(fs, new BytePath(Uint8Array.of(...directory.bytes(), 47, 255)), Buffer.from("file"));
  await mkdirFusePath(fs, new BytePath(Uint8Array.of(...directory.bytes(), 47, 254)));
  const lookup = t.mock.method(fs, "lookup");
  const result = await shell.exec("[[ -e $'/work/\\xff/\\xff' && -f $'/work/\\xff/\\xff' && -s $'/work/\\xff/\\xff' && -d $'/work/\\xff/\\xfe' && ! -e $'/work/\\xff/\\xc3' ]]");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(lookup.mock.callCount(), 5, "one parent walk and one lookup per distinct leaf");
});
