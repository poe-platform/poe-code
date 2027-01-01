import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, resolveFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, toByteSource } from "safe-bash-contracts";
import { createTouchCommand } from "./index.js";

const original = { atimeNs: 1000000011n, mtimeNs: 2000000022n };
const reference = { atimeNs: 1577836800123456789n, mtimeNs: 1580515200987654321n };
const contents = Uint8Array.of(112, 114, 101, 115, 101, 114, 118, 101, 100, 0, 255);

// Recorded GNU touch 9.4 selections. Repetition accumulates, including aliases;
// invalid selections fail before touching any operand, regardless of position.
for (const [selection, access, modify, invalid] of [
  // GNU accepts every nonempty prefix, even when aliases share a prefix.
  ...[
    ["a", "ac", "acc", "acce", "acces", "access", "at", "ati", "atim", "atime", "u", "us", "use"],
    ["m", "mo", "mod", "modi", "modif", "modify", "mt", "mti", "mtim", "mtime"],
    ["", "invalid", "accessx", "atimex", "usex", "modifyx", "mtimex", "A", "M", "Access", "MTIME"],
  ].flatMap((values, group) => values.flatMap(selection => [
    [[`--time=${selection}`], group === 0, group === 1, group === 2] as const,
    [["--time", selection], group === 0, group === 1, group === 2] as const,
  ])),
  [["--time=a", "--time=m"], true, true, false],
  [["--time", "mt", "--time", "u"], true, true, false],
  [["--time=invalid", "--time=a"], false, false, true],
  [["--time", "", "--time", "m"], false, false, true],
  [["--time=at", "--time=invalid"], false, false, true],
  [["--time=access", "--time=modify"], true, true, false],
  [["--time=modify", "--time=access"], true, true, false],
  [["--time", "atime", "--time", "mtime"], true, true, false],
  [["--time", "mtime", "--time", "atime"], true, true, false],
  [["--time=use", "--time", "modify"], true, true, false],
  [["--time=mtime", "--time", "use"], true, true, false],
  [["--time=access", "--time=access"], true, false, false],
  [["--time", "modify", "--time", "modify"], false, true, false],
  [["--time=atime"], true, false, false],
  [["--time=mtime"], false, true, false],
  [["-a", "--time=modify"], true, true, false],
  [["--time=access", "-m"], true, true, false],
  [["--time=invalid", "--time=access"], false, false, true],
  [["--time", "invalid", "--time", "modify"], false, false, true],
  [["--time=access", "--time=invalid"], false, false, true],
] as const) for (const [source, expected] of [
  [["-d", "@0"], { atimeNs: 0n, mtimeNs: 0n }],
  [["-r", "/reference", "-d", "1 second"], { atimeNs: 1577836801123456789n, mtimeNs: 1580515201987654321n }],
] as const) for (const bytes of [false, true]) {
  test(`touch ${selection.join(" ")} ${source.join(" ")} with ${bytes ? "byte" : "string"} arguments`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [path, times] of [["/target", original], ["/second", original], ["/reference", reference]] as const) {
        await writeFuseFile(fs, path, contents);
        const entry = await resolveFusePath(fs, path);
        try { await fs.setattr!(entry.ino, times); }
        finally { await entry.forget(); }
      }
      const args = [...selection, ...source, "/target", "/new", "/second"];
      const values = createCommandArguments(bytes ? args.map(arg => shellValueFromBytes(new TextEncoder().encode(arg))) : args);
      let stdout = "", stderr = "";
      const result = await createTouchCommand().execute({
        command: "touch", args: values.args, argumentValues: values, cwd: "/", fs,
        env: { TZ: "UTC", LC_ALL: "C" }, stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      });
      assert.equal(result.exitCode, invalid ? 1 : 0, stderr);
      assert.equal(stdout, "");
      if (invalid) assert.match(stderr, /^touch: invalid argument '[^']*' for '--time'/);
      else assert.equal(stderr, "");
      for (const path of ["/target", "/second"]) {
        const stat = await statFusePath(fs, path);
        assert.equal(stat.atimeNs, access ? expected.atimeNs : original.atimeNs);
        assert.equal(stat.mtimeNs, modify ? expected.mtimeNs : original.mtimeNs);
        assert.deepEqual(await readFuseFile(fs, path), contents);
      }
      if (invalid) await assert.rejects(statFusePath(fs, "/new"), { code: "ENOENT" });
      else {
        const created = await statFusePath(fs, "/new");
        if (access) assert.equal(created.atimeNs, expected.atimeNs);
        if (modify) assert.equal(created.mtimeNs, expected.mtimeNs);
        assert.deepEqual(await readFuseFile(fs, "/new"), new Uint8Array());
      }
      const unchanged = await statFusePath(fs, "/reference");
      assert.equal(unchanged.atimeNs, reference.atimeNs);
      assert.equal(unchanged.mtimeNs, reference.mtimeNs);
      assert.deepEqual(await readFuseFile(fs, "/reference"), contents);
    } finally { await fs.destroy(); }
  });
}
