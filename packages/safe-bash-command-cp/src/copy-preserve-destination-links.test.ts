import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, mkdirFusePath, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { CommandRegistry, toByteSource, type CommandDefinition } from "safe-bash-contracts";
import { createCpCommand, createCpCommands, cpCommands } from "./index.js";

const factories = {
  direct: createCpCommand,
  family: () => createCpCommands()[0]!,
  plugin: () => {
    const commands = new CommandRegistry();
    cpCommands().setup({ commands, use() {}, registerFileSystem() {} });
    return commands.get("cp")!;
  },
};

async function run(command: CommandDefinition, fs: ReturnType<typeof createMemoryFuseFileSystem>, args: string[]) {
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: "cp", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""),
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  return { ...result, stdout, stderr };
}

const oldBytes = new TextEncoder().encode("seed\n");
const success = { exitCode: 0, stdout: "", stderr: "" };
const profiles = ["--preserve=links", "-a", "--preserve=all"];

// GNU cp replaces a multiply linked destination only when copying data with
// link preservation. An independent destination keeps its original inode.
for (const [factory, create] of Object.entries(factories)) {
  for (const profile of profiles) {
    for (const [payload, bytes] of Object.entries({
      binary: Uint8Array.of(0, 255, 128, 10), empty: new Uint8Array(), text: new TextEncoder().encode("new\ncontents\n"),
    })) {
      for (const linked of [true, false]) {
        test(`cp ${factory} ${profile} copies ${payload} over a ${linked ? "linked" : "single"} destination`, async () => {
          const fs = createMemoryFuseFileSystem();
          try {
            await writeFuseFile(fs, "/src", bytes, { mode: 0o640 });
            await setattrFusePath(fs, "/src", { mtimeNs: 1000000000n });
            await writeFuseFile(fs, "/dest", oldBytes, { mode: 0o600 });
            await setattrFusePath(fs, "/dest", { mtimeNs: 2000000000n });
            if (linked) await linkFusePath(fs, "/dest", "/alias");
            const original = await statFusePath(fs, "/dest");

            assert.deepEqual(await run(create(), fs, [profile, "src", "dest"]), success);
            const destination = await statFusePath(fs, "/dest");
            assert.deepEqual(await readFuseFile(fs, "/dest"), bytes);
            assert.equal(destination.ino === original.ino, !linked);
            assert.equal(destination.mode! & 0o777, linked || profile !== "--preserve=links" ? 0o640 : 0o600);
            if (profile !== "--preserve=links") assert.equal(destination.mtimeNs, 1000000000n);
            if (linked) {
              const alias = await statFusePath(fs, "/alias");
              assert.equal(alias.ino, original.ino);
              assert.equal(alias.nlink, 1n);
              assert.equal(alias.mode! & 0o777, 0o600);
              assert.equal(alias.mtimeNs, original.mtimeNs);
              assert.deepEqual(await readFuseFile(fs, "/alias"), oldBytes);
            }
          } finally { await fs.destroy(); }
        });
      }
    }
  }

  for (const [options, effect] of [
    [[], "overwrite"],
    [["--preserve=mode"], "mode"],
    [["--preserve=links", "--attributes-only"], "skip"],
    [["--preserve=links", "--update=none"], "skip"],
    [["--preserve=links", "--update=older"], "skip"],
    [["--preserve=links", "-n"], "skip"],
    [["--preserve=links", "--backup=numbered"], "backup"],
    [["--preserve=links"], "same"],
  ] as const) {
    test(`cp ${factory} keeps destination-link controls: ${effect} ${options.join(" ")}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        const bytes = Uint8Array.of(0, 255);
        await writeFuseFile(fs, "/src", bytes, { mode: 0o640 });
        await setattrFusePath(fs, "/src", { mtimeNs: 1000000000n });
        await writeFuseFile(fs, "/dest", oldBytes, { mode: 0o600 });
        await setattrFusePath(fs, "/dest", { mtimeNs: 2000000000n });
        await linkFusePath(fs, "/dest", "/alias");
        const original = await statFusePath(fs, "/dest");
        const result = await run(create(), fs, [...options, effect === "same" ? "alias" : "src", "dest"]);
        assert.deepEqual(result, effect === "same"
          ? { exitCode: 1, stdout: "", stderr: "cp: 'alias' and 'dest' are the same file\n" } : success);
        const overwritten = effect === "overwrite" || effect === "mode";
        assert.deepEqual(await readFuseFile(fs, "/alias"), overwritten ? bytes : oldBytes);
        const alias = await statFusePath(fs, "/alias");
        assert.equal(alias.ino, original.ino);
        assert.equal(alias.mode! & 0o777, effect === "mode" ? 0o640 : 0o600);
        if (!overwritten) assert.equal(alias.mtimeNs, original.mtimeNs);
        const destination = await statFusePath(fs, "/dest");
        assert.equal(destination.ino === original.ino, effect !== "backup");
        assert.deepEqual(await readFuseFile(fs, "/dest"), overwritten || effect === "backup" ? bytes : oldBytes);
        if (effect === "backup") {
          assert.equal((await statFusePath(fs, "/dest.~1~")).ino, original.ino);
          assert.deepEqual(await readFuseFile(fs, "/dest.~1~"), oldBytes);
        }
      } finally { await fs.destroy(); }
    });
  }

  for (const profile of profiles) {
    test(`cp ${factory} ${profile} refreshes the mode of a recursively copied hard-link pair`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, "/src");
        await writeFuseFile(fs, "/src/a", oldBytes, { mode: 0o600 });
        await linkFusePath(fs, "/src/a", "/src/b");
        const command = create();
        const args = ["-RT", profile, "src", "dest"];
        assert.deepEqual(await run(command, fs, args), success);
        await linkFusePath(fs, "/dest/a", "/alias");
        const original = await statFusePath(fs, "/alias");
        const bytes = Uint8Array.of(255, 0, 254);
        await writeFuseFile(fs, "/src/a", bytes);
        await setattrFusePath(fs, "/src/a", { mode: 0o640 });
        assert.deepEqual(await run(command, fs, args), success);
        const first = await statFusePath(fs, "/dest/a");
        const second = await statFusePath(fs, "/dest/b");
        assert.equal(first.ino, second.ino);
        assert.equal(first.nlink, 2n);
        assert.notEqual(first.ino, original.ino);
        for (const path of ["/dest/a", "/dest/b"]) {
          assert.equal((await statFusePath(fs, path)).mode! & 0o777, 0o640);
          assert.deepEqual(await readFuseFile(fs, path), bytes);
        }
        assert.equal((await statFusePath(fs, "/alias")).mode! & 0o777, 0o600);
        assert.deepEqual(await readFuseFile(fs, "/alias"), oldBytes);
      } finally { await fs.destroy(); }
    });
  }
}
