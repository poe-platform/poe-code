import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { printfCommand } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/index.js";

const redirects = [
  ["read", (path: string) => `read -r -n 8 value < ${path} && printf %s "$value"`, "sentinel", "sentinel"],
  ["overwrite", (path: string) => `printf changed > ${path}`, "", "changed"],
  ["append", (path: string) => `printf plus >> ${path}`, "", "sentinelplus"],
  ["read/write", (path: string) => `printf XYZ 1<> ${path}`, "", "XYZtinel"],
  ["force overwrite", (path: string) => `set -C; printf changed >| ${path}`, "", "changed"],
  ["combined output", (path: string) => `printf changed &> ${path}`, "", "changed"],
  ["combined append", (path: string) => `printf plus &>> ${path}`, "", "sentinelplus"],
  ["implicit output filename", (path: string) => `printf changed >& ${path}`, "", "changed"],
  ["cached output parent", (path: string) => `printf changed > /work/first > ${path}`, "", "changed"],
  ["substitution shortcut", (path: string) => `value=$(< ${path}) && printf %s "$value"`, "sentinel", "sentinel"],
] as const;

for (const bytes of ["\\xff", "\\xfe", "\\xef\\xbf\\xbd"]) {
  const valid = bytes === "\\xef\\xbf\\xbd";
  for (const variable of [false, true]) for (const [name, script, stdout, content] of redirects) {
    test(`${name} preserves ${bytes} pathname (${variable ? "relative variable" : "absolute literal"})`, async t => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/work");
      await writeFuseFile(fs, "/work/�", new TextEncoder().encode("sentinel"));
      const shell = new Shell({ fs }).register(printfCommand);
      t.after(() => shell.dispose());
      const path = variable ? '"$path"' : `$'/work/${bytes}'`;
      const prefix = variable ? `cd /work; path=$'${bytes}'; ` : "";
      const result = await shell.exec(prefix + script(path));
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/�")), valid ? content : "sentinel");
      assert.equal(result.stdout, valid ? stdout : "");
      assert.equal(result.exitCode, valid ? 0 : 1, result.stderr);
      if (valid) assert.equal(result.stderr, "");
      else assert.match(result.stderr, /ENOTSUP/u);
    });
  }
}

for (const byte of [0xff, 0xfe]) {
  test(`a byte-capable backend receives raw ${byte} names for every file mode`, async t => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/raw", new TextEncoder().encode("sentinel"));
    await writeFuseFile(backing, "/�", new TextEncoder().encode("untouched"));
    const fs = {
      ...backing,
      lookup(parent: Parameters<typeof backing.lookup>[0], name: Uint8Array, options?: Parameters<typeof backing.lookup>[2]) {
        return backing.lookup(parent, name.length === 1 && name[0] === byte ? new TextEncoder().encode("raw") : name, options);
      },
    };
    const shell = new Shell({ fs }).register(printfCommand);
    t.after(() => shell.dispose());
    const result = await shell.exec(`path=$'/\\x${byte.toString(16)}'; printf changed > "$path"; printf plus >> "$path"; printf XYZ 1<> "$path"; read -r -n 11 value < "$path"; printf '%s/%s' "$value" "$(< "$path")"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "XYZngedplus/XYZngedplus");
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/raw")), "XYZngedplus");
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/�")), "untouched");
  });
}

test("Unicode filenames and byte-valued descriptor syntax retain ordinary effects", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).register(printfCommand);
  t.after(() => shell.dispose());
  const result = await shell.exec("printf café > /résumé; exec 3</résumé; read -r -n 4 value <&$'\\x33'; printf %s \"$value\" >&$'\\x31'; exec 3<&$'\\x2d'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "café");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/résumé")), "café");
});
