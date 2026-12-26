import { expect, test } from "vitest";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes } from "safe-bash-contracts";
import { createWdiffCommand } from "./index.js";

async function compare(args: (string | Uint8Array)[], stdin = "") {
  const memory = createMemoryFuseFileSystem();
  // Encode components reversibly: the memory provider itself requires UTF-8.
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
  };
  delete fs.statChild; delete fs.statChildren; delete fs.readdirChild; delete fs.scanTree;
  const stdout: Buffer[] = []; const stderr: Buffer[] = [];
  try {
    for (const [name, contents] of [
      [Buffer.from("78ff", "hex"), "old words"], [Buffer.from("78fe", "hex"), "other words"],
      [Buffer.from("x�"), "WRONG DECOY"], [Buffer.from("xé"), "old words"],
      [Buffer.from("old"), "old words"], [Buffer.from("new"), "new words"],
      [Buffer.from("64ff", "hex"), "-old words\n+new words\n"],
      [Buffer.from("d�"), "-WRONG\n+DECOY\n"], [Buffer.from("d"), "-old words\n+new words\n"],
    ] as const) {
      const path = new BytePath(Buffer.concat([Buffer.from("/"), name]));
      await writeFuseFile(fs, path, Buffer.from(contents));
      expect(await readFuseFile(fs, path)).toEqual(new Uint8Array(Buffer.from(contents)));
    }
    const argumentValues = createCommandArguments(args.map(value => typeof value === "string" ? value : shellValueFromBytes(value)));
    const result = await createWdiffCommand().execute({
      command: "wdiff", args: argumentValues.args, argumentValues, fs, cwd: "/", env: {},
      signal: new AbortController().signal,
      stdin: (async function* () { yield Buffer.from(stdin); })(),
      stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
      stderr: { async write(bytes) { stderr.push(Buffer.from(bytes)); } },
    });
    return { code: result.exitCode, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
  } finally { await fs.destroy(); }
}

// Recorded GNU wdiff 1.2.2 outputs, LC_ALL=C; fixture contents have no final newline.
test.each([
  ["78ff", "old", 1], ["78fe", "other", 1], ["78efbfbd", "WRONG DECOY", 0],
  ["78c3a9", "old", 1], ["6f6c64", "old", 1],
] as const)("preserves operand %s on either side and in statistics", async (hex, word, common) => {
  const name = Buffer.from(hex, "hex");
  for (const reverse of [false, true]) {
    for (const flag of ["", "-s", "-s123"]) {
      const names = reverse ? [Buffer.from("new"), name] : [name, Buffer.from("new")];
      const left = common ? (reverse ? "new" : word) : (reverse ? "new words" : word);
      const right = common ? (reverse ? word : "new") : (reverse ? word : "new words");
      const output = flag === "-s123" ? [] : [Buffer.from(`[-${left}-]{+${right}+}${common ? " words" : ""}`)];
      if (flag) {
        for (const [side, category] of ["deleted", "inserted"].entries()) {
          output.push(names[side]!, Buffer.from(`: 2 words  ${common} ${common * 50}% common  0 0% ${category}  ${2 - common} ${(2 - common) * 50}% changed\n`));
        }
      }
      expect(await compare([...(flag ? [flag] : []), ...names])).toEqual({ code: 1, stdout: Buffer.concat(output), stderr: "" });
    }
  }
});

test.each(["64ff", "64efbfbd", "64"])("preserves unified-diff operand %s", async hex => {
  const decoy = hex === "64efbfbd";
  for (const statistics of [false, true]) {
    const expected = statistics
      ? ["deleted", "inserted"].map(category => `(null): ${decoy ? "1 word  0 0% common" : "2 words  1 50% common"}  0 0% ${category}  1 ${decoy ? 100 : 50}% changed\n`).join("")
      : decoy ? "[-WRONG-]{+DECOY+}\n" : "[-old-]{+new+} words\n";
    expect(await compare([statistics ? "-ds123" : "-d", Buffer.from(hex, "hex")])).toEqual({ code: 1, stdout: Buffer.from(expected), stderr: "" });
  }
});

test("keeps stdin selection and labels for literal dash and omitted diff input", async () => {
  expect(await compare(["-s123", Buffer.from("-"), "new"], "old words")).toEqual({
    code: 1, stderr: "", stdout: Buffer.from("(null): 2 words  1 50% common  0 0% deleted  1 50% changed\nnew: 2 words  1 50% common  0 0% inserted  1 50% changed\n"),
  });
  for (const operands of [[], [Buffer.from("-")], [""]]) {
    expect(await compare(["-d", ...operands], "-old words\n+new words\n")).toEqual({ code: 1, stderr: "", stdout: Buffer.from("[-old-]{+new+} words\n") });
  }
});
