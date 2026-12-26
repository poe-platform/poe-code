import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, symlinkFusePath, linkFusePath, readFuseFile, readlinkFusePath, setattrFusePath, statFusePath } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { createLsCommand, type LsCommandsOptions } from "./index.js";

// The memory provider accepts UTF-8 names; expose native byte names over its inodes.
function byteNameFileSystem(): FuseFileSystem {
  const backing = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...backing,
    lookup(parent, name, options) { return backing.lookup(parent, key(name), options); },
    mkdir(parent, name, mode, options) { return backing.mkdir!(parent, key(name), mode, options); },
    create(parent, name, options) { return backing.create!(parent, key(name), options); },
    symlink(parent, name, target, options) { return backing.symlink!(parent, key(name), key(target), options); },
    async readlink(...args) { return Buffer.from(Buffer.from(await backing.readlink(...args)).toString(), "hex"); },
    async readdir(...args) {
      const page = await backing.readdir(...args);
      return { ...page, entries: page.entries.map(entry => ({ ...entry, name: Buffer.from(Buffer.from(entry.name).toString(), "hex") })) };
    },
  };
  delete fs.statChild; delete fs.statChildren; delete fs.readdirChild; delete fs.scanTree;
  return fs;
}

async function list(names: (string | Uint8Array)[], args: string[], configuration: LsCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  const fs = byteNameFileSystem();
  await mkdirFusePath(fs, "/d");
  for (const name of names) await writeFuseFile(fs, new BytePath(Buffer.concat([Buffer.from("/d/"), Buffer.from(name)])), new Uint8Array());
  const chunks: Uint8Array[] = [];
  let stderr = "";
  const result = await createLsCommand(configuration).execute({
    command: "ls", args, fs, cwd: "/d", env: { LC_ALL: "C.UTF-8", TZ: "UTC" },
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...overrides,
  });
  return { ...result, stdout: Buffer.concat(chunks), stderr };
}

// Recorded GNU coreutils 9.4/9.10 extension order, including raw suffixes.
for (const locale of ["C", "C.UTF-8"]) {
  for (const [label, names, ordered, quoted] of [
    ["raw", ["612e80", "622eff", "632efe"], ["612e80", "632efe", "622eff"], ['"a.\\200"', '"c.\\376"', '"b.\\377"']],
    ["mixed", ["612ec3a9", "622ee7958c", "632eff"], ["612ec3a9", "622ee7958c", "632eff"],
      locale === "C" ? ['"a.\\303\\251"', '"b.\\347\\225\\214"', '"c.\\377"'] : ['"a.é"', '"b.界"', '"c.\\377"']],
    ["UTF-8", ["612ec3a9", "622ee7958c", "632e7a"], ["632e7a", "612ec3a9", "622ee7958c"],
      locale === "C" ? ['"c.z"', '"a.\\303\\251"', '"b.\\347\\225\\214"'] : ['"c.z"', '"a.é"', '"b.界"']],
    ["ties", ["612eff", "622eff"], ["612eff", "622eff"], ['"a.\\377"', '"b.\\377"']],
  ] as const) {
    for (const args of [["-X"], ["--sort=extension"], ["-Xr"], ["-XQ"], ["-XrQ"], ["-1"]]) {
      test(`ls ${label} extension order ${locale} ${args.join(" ")}`, async () => {
        const reverse = args[0]!.startsWith("-Xr");
        const rows = args[0]!.includes("Q") ? quoted.map(name => Buffer.from(name))
          : (args[0] === "-1" ? names : ordered).map(name => Buffer.from(name, "hex"));
        if (reverse) rows.reverse();
        assert.deepEqual(await list(names.map(name => Buffer.from(name, "hex")).reverse(), args, {}, { env: { LC_ALL: locale } }), {
          exitCode: 0, stdout: Buffer.concat(rows.flatMap(name => [name, Buffer.from("\n")])), stderr: "",
        });
      });
    }
  }
}

test("ls byte extension sorting retains dots, full-name ties, and file data", async () => {
  const fs = byteNameFileSystem();
  await mkdirFusePath(fs, "/d");
  // No suffix, trailing dot, leading dot, ASCII suffix on a raw name,
  // then equal raw suffixes tied by the complete UTF-8/raw filename bytes.
  const ordered = ["ff", "ff2e", "2e61", "ff2e61", "c3a92eff", "e7958c2eff", "ff2eff"];
  for (const hex of [...ordered].reverse()) {
    await writeFuseFile(fs, new BytePath(Buffer.from("2f642f" + hex, "hex")), Buffer.from(hex));
  }
  for (const env of [{ LC_ALL: "C" }, { LC_ALL: "C.UTF-8" }, { LC_COLLATE: "C", LC_CTYPE: "en_US.UTF-8" }]) {
    assert.deepEqual(await list([], ["-AX"], {}, { fs, env }), {
      exitCode: 0, stdout: Buffer.from(ordered.join("0a") + "0a", "hex"), stderr: "",
    });
  }
  for (const hex of ordered) {
    assert.deepEqual(Buffer.from(await readFuseFile(fs, new BytePath(Buffer.from("2f642f" + hex, "hex")))), Buffer.from(hex));
  }
  await fs.destroy?.();
});

// Recorded GNU coreutils 9.4/9.10 outputs for mixed UTF-8 and raw names.
for (const locale of ["C", "C.UTF-8"]) {
  for (const [args, expected] of [
    [["-v"], "c3a90ae7958c0aff0a"],
    [["-vr"], "ff0ae7958c0ac3a90a"],
    [["-vQ"], Buffer.from(locale === "C" ? '"\\303\\251"\n"\\347\\225\\214"\n"\\377"\n' : '"é"\n"界"\n"\\377"\n').toString("hex")],
    [["-vrQ"], Buffer.from(locale === "C" ? '"\\377"\n"\\347\\225\\214"\n"\\303\\251"\n' : '"\\377"\n"界"\n"é"\n').toString("hex")],
    [["-1"], "c3a90ae7958c0aff0a"],
  ] as const) test(`ls mixed-byte version order ${locale} ${args.join(" ")}`, async () => {
    assert.deepEqual(await list([Buffer.from([255]), "é", "界"], [...args], {}, { env: { LC_ALL: locale } }), {
      exitCode: 0, stdout: Buffer.from(expected, "hex"), stderr: "",
    });
  });
}

test("ls version order uses raw bytes for high-byte prefixes and numeric ties", async () => {
  const names = [Buffer.from([0xff]), "界", "é", Buffer.from([0x9f]), Buffer.from([0x80])];
  assert.deepEqual(await list(names, ["-v"]), { exitCode: 0, stdout: Buffer.from("800a9f0ac3a90ae7958c0aff0a", "hex"), stderr: "" });
  for (const prefix of [Buffer.from("é"), Buffer.from([0xff])]) {
    const suffixes = ["~", "", "001", "01", "1", "2.tar.gz", "2.1", "10", "9007199254740992", "9007199254740993"];
    const ordered = suffixes.map(suffix => Buffer.concat([prefix, Buffer.from(suffix)]));
    assert.deepEqual(await list([...ordered].reverse(), ["-v"]), {
      exitCode: 0, stdout: Buffer.concat(ordered.flatMap(name => [name, Buffer.from("\n")])), stderr: "",
    });
  }
});

// Recorded GNU coreutils 9.4/9.10 outputs; invalid bytes must stay distinct
// from one another and from the valid UTF-8 replacement character.
const patternNames = ["a", Buffer.from([0x78, 0xff]), Buffer.from([0x78, 0xfe]), "�"];
for (const option of ["-I", "-1I", "--ignore", "--hide"]) {
  for (const attached of [false, true]) {
    test(`ls preserves pattern bytes in ${option} (${attached ? "attached" : "separate"})`, async () => {
      for (const [pattern, expected] of [
        [Buffer.from([0x2a, 0xff]), "610a78fe0aefbfbd0a"],
        [Buffer.from([0x2a, 0xfe]), "610a78ff0aefbfbd0a"],
        [Buffer.from("*�"), "610a78fe0a78ff0a"],
        [Buffer.from("a*"), "78fe0a78ff0aefbfbd0a"],
      ] as const) {
        const args = attached
          ? [Buffer.concat([Buffer.from(option + (option.startsWith("--") ? "=" : "")), pattern])]
          : [option, pattern];
        const values = createCommandArguments(args.map(arg => typeof arg === "string" ? arg : shellValueFromBytes(arg)));
        for (const locale of ["C", "C.UTF-8"]) {
          assert.deepEqual(await list(patternNames, [], {}, {
            args: values.args, argumentValues: values, env: { LC_ALL: locale },
          }), { exitCode: 0, stdout: Buffer.from(expected, "hex"), stderr: "" });
        }
      }
    });
  }
}

test("ls raw patterns accumulate and retain hide precedence and explicit operands", async () => {
  const pattern = shellValueFromBytes(Buffer.from([0x2a, 0xff]));
  for (const flag of ["-a", "-A"]) {
    for (const args of [[flag, "--hide", pattern], ["--hide", pattern, flag]]) {
      const values = createCommandArguments(args);
      assert.deepEqual(await list(patternNames, [], {}, { args: values.args, argumentValues: values }), {
        exitCode: 0, stdout: Buffer.from((flag === "-a" ? "2e0a2e2e0a" : "") + "610a78fe0a78ff0aefbfbd0a", "hex"), stderr: "",
      });
    }
    const values = createCommandArguments([flag, "--hide=*", "-I", pattern, "--ignore", shellValueFromBytes(Buffer.from([0x2a, 0xfe]))]);
    assert.deepEqual(await list(patternNames, [], {}, { args: values.args, argumentValues: values }), {
      exitCode: 0, stdout: Buffer.from((flag === "-a" ? ".\n..\n" : "") + "a\n�\n"), stderr: "",
    });
  }
  const values = createCommandArguments(["-I", pattern, "--hide=*", "--", "�"]);
  assert.deepEqual(await list(patternNames, [], {}, { args: values.args, argumentValues: values }), {
    exitCode: 0, stdout: Buffer.from("�\n"), stderr: "",
  });
});

test("ls text patterns retain Unicode wildcard matching", async () => {
  assert.deepEqual(await list(["é", "ab", "�"], ["-I?"]), {
    exitCode: 0, stdout: Buffer.from("ab\n"), stderr: "",
  });
});

// GNU coreutils ls: NUL changes record terminators, and resets quoting/hiding
// in option order; it forces columns to single-column but retains long format.
test("ls zero separates literal names and honors later quoting", async () => {
  for (const args of [["--zero"], ["-qQ", "--zero"], ["--zero", "-C"]]) {
    assert.deepEqual(await list(["a\nb", "é"], args), { exitCode: 0, stdout: Buffer.from("a\nb\0é\0"), stderr: "" });
  }
  assert.deepEqual(await list(["a\nb"], ["--zero", "-Q"]), { exitCode: 0, stdout: Buffer.from('"a\\nb"\0'), stderr: "" });
  const long = await list(["a"], ["-l", "--zero", "--time-style=+X", "a"]);
  assert.deepEqual(long, { exitCode: 0, stdout: Buffer.from("-rw-rw-rw- 1 0 0 0 X a\0"), stderr: "" });
});

// Recorded GNU coreutils 9.7/9.10 behavior: directory headings and group
// separators keep LF even when file names are terminated by NUL.
test("ls zero retains LF directory headings and group separators", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d/tree", { recursive: true });
  for (const [name, contents] of [["z", "a"], ["aa", "aaa"], ["b", "bb"]] as const) {
    await writeFuseFile(fs, `/d/tree/${name}`, Buffer.from(contents));
    await setattrFusePath(fs, `/d/tree/${name}`, { mode: 0o644 });
  }
  for (const [args, expected] of [
    [["--zero", "-R", "tree"], "tree:\naa\0b\0z\0"],
    [["--zero", "tree"], "aa\0b\0z\0"],
    [["-R", "tree"], "tree:\naa\nb\nz\n"],
  ] as const) {
    assert.deepEqual(await list([], [...args], {}, { fs }), {
      exitCode: 0, stdout: Buffer.from(expected), stderr: "",
    });
  }

  await mkdirFusePath(fs, "/d/tree/sub");
  await linkFusePath(fs, "/d/tree/aa", "/d/tree/sub/hard");
  await symlinkFusePath(fs, "../aa", "/d/tree/sub/link");
  for (const [args, expected] of [
    [["--zero", "-R", "tree"], "tree:\naa\0b\0sub\0z\0\ntree/sub:\nhard\0link\0"],
    [["--zero", "tree", "tree/sub"], "tree:\naa\0b\0sub\0z\0\ntree/sub:\nhard\0link\0"],
    [["--zero", "tree/z", "tree/sub"], "tree/z\0\ntree/sub:\nhard\0link\0"],
    [["-R", "tree"], "tree:\naa\nb\nsub\nz\n\ntree/sub:\nhard\nlink\n"],
  ] as const) {
    assert.deepEqual(await list([], [...args], {}, { fs }), {
      exitCode: 0, stdout: Buffer.from(expected), stderr: "",
    });
  }
  for (const [name, contents] of [["z", "a"], ["aa", "aaa"], ["b", "bb"]] as const) {
    assert.deepEqual(await readFuseFile(fs, `/d/tree/${name}`), new TextEncoder().encode(contents));
    assert.equal((await statFusePath(fs, `/d/tree/${name}`)).mode! & 0o7777, 0o644);
  }
  assert.equal((await statFusePath(fs, "/d/tree/aa")).ino, (await statFusePath(fs, "/d/tree/sub/hard")).ino);
  assert.equal(await readlinkFusePath(fs, "/d/tree/sub/link"), "../aa");
});

test("ls hides controls after quoting and show-control-chars clears hiding", async () => {
  for (const args of [["-q"], ["--hide-control-chars"], ["--show-control-chars", "-q"]]) {
    assert.deepEqual(await list(["a\tb\nc", "界"], args), { exitCode: 0, stdout: Buffer.from("a?b?c\n界\n"), stderr: "" });
  }
  assert.equal((await list(["a\tb"], ["-q", "--show-control-chars"])).stdout.toString(), "a\tb\n");
  assert.equal((await list(["a\tb"], ["-qb"])).stdout.toString(), "a\\tb\n");
  assert.equal((await list(["é"], ["-q"], {}, { env: { LC_ALL: "C" } })).stdout.toString(), "??\n");
});

test("ls columns and commas measure Unicode display cells", async () => {
  assert.deepEqual(await list(["界", "é", "zz", "aaa"], ["-C", "-w9", "-T0"]), {
    exitCode: 0, stdout: Buffer.from("aaa  zz\né    界\n"), stderr: "",
  });
  assert.equal((await list(["界", "é", "zz", "aaa"], ["-m", "-w8"])).stdout.toString(), "aaa, é,\nzz, 界\n");
});

// Recorded GNU coreutils outputs: selective shell quotes align filename contents
// in columns and long listings, but not in single-column or comma output.
for (const style of ["shell", "shell-escape", "shell-always", "shell-escape-always", "literal"]) {
  for (const [args, selective, always, literal] of [
    [["-C", "-w20", "-T0"], " a  'a b'\n", "'a'  'a b'\n", "a  a b\n"],
    [["-x", "-w20", "-T0"], " a  'a b'\n", "'a'  'a b'\n", "a  a b\n"],
    [["-1"], "a\n'a b'\n", "'a'\n'a b'\n", "a\na b\n"],
    [["-m", "-w20"], "a, 'a b'\n", "'a', 'a b'\n", "a, a b\n"],
    [["-gG", "--time-style=+X", "a", "a b"],
      "-rw-rw-rw- 1 0 X  a\n-rw-rw-rw- 1 0 X 'a b'\n",
      "-rw-rw-rw- 1 0 X 'a'\n-rw-rw-rw- 1 0 X 'a b'\n",
      "-rw-rw-rw- 1 0 X a\n-rw-rw-rw- 1 0 X a b\n"],
  ] as const) test(`ls aligns mixed quoting: ${style} ${args.join(" ")}`, async () => {
    const expected = style === "literal" ? literal : style.endsWith("always") ? always : selective;
    assert.deepEqual(await list(["a", "a b"], [`--quoting-style=${style}`, ...args]), {
      exitCode: 0, stdout: Buffer.from(expected), stderr: "",
    });
  });
}

for (const style of ["shell", "shell-escape"]) {
  for (const [names, args, expected] of [
    [["a", "a b"], ["-C", "-w8", "-T0"], " a\n'a b'\n"],
    [["a", "a b"], ["-C", "-w10", "-T0"], " a  'a b'\n"],
    [["a", "a b"], ["-C", "-w20", "-T4"], " a\t'a b'\n"],
    [["a", "a b", "cc", "d e"], ["-C", "-w13", "-T0"], " a      cc\n'a b'  'd e'\n"],
    [["a", "a b", "cc", "d e"], ["-x", "-w12", "-T0"], " a   'a b'\n cc  'd e'\n"],
    [["a", "a b", "cc", "d e"], ["-C", "-w20", "-T4"], " a\t    cc\n'a b'  'd e'\n"],
    [["a b", "d e"], ["-C", "-w20", "-T0"], "'a b'  'd e'\n"],
    [["a", "cc"], ["-C", "-w20", "-T0"], "a  cc\n"],
    [["a", "a'b"], ["-C", "-w20", "-T0"], " a  \"a'b\"\n"],
  ] as const) test(`ls selective quoting preserves widths and tabs: ${style} ${names} ${args.join(" ")}`, async () => {
    assert.deepEqual(await list([...names], [`--quoting-style=${style}`, ...args]), {
      exitCode: 0, stdout: Buffer.from(expected), stderr: "",
    });
  });
}

test("ls quote alignment preserves raw names and dired filename ranges", async () => {
  assert.deepEqual(await list(["a b", Buffer.from([255])], ["-C", "-w20", "-T0", "--quoting-style=shell"]), {
    exitCode: 0, stdout: Buffer.from([39, 97, 32, 98, 39, 32, 32, 32, 255, 10]), stderr: "",
  });
  const result = await list(["a", "a b"], ["-gGD", "--time-style=+X", "--quoting-style=shell", "a", "a b"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const positions = result.stdout.toString().split("\n").find(line => line.startsWith("//DIRED//"))!.split(" ").slice(1).map(Number);
  assert.deepEqual(positions.filter((_, index) => index % 2 === 0)
    .map((start, index) => result.stdout.subarray(start, positions[index * 2 + 1]).toString()), ["a", "'a b'"]);
});

test("ls quote alignment resets per directory and excludes symlink targets", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d/first", { recursive: true });
  await mkdirFusePath(fs, "/d/second");
  await writeFuseFile(fs, "/d/first/a", new Uint8Array());
  await writeFuseFile(fs, "/d/first/a b", new Uint8Array());
  await symlinkFusePath(fs, "a b", "/d/second/link");
  const result = await list([], ["-gG", "--time-style=+X", "--quoting-style=shell", "first", "second"], {}, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.toString().includes(" X  a\n"));
  assert.ok(result.stdout.toString().endsWith(" X link -> 'a b'\n"));
});

// Recorded GNU coreutils 9.4/9.10 outputs, including the final-item allowance.
for (const [names, cases] of [
  [["a", "bbb"], [[5, "a,\nbbb\n"], [6, "a,\nbbb\n"], [7, "a, bbb\n"], [8, "a, bbb\n"], [9, "a, bbb\n"], [0, "a, bbb\n"]]],
  [["a", "bb", "c"], [[4, "a,\nbb,\nc\n"], [5, "a,\nbb,\nc\n"], [6, "a, bb,\nc\n"], [7, "a, bb,\nc\n"], [8, "a, bb,\nc\n"], [9, "a, bb, c\n"], [0, "a, bb, c\n"]]],
  [["a", "界"], [[4, "a,\n界\n"], [5, "a,\n界\n"], [6, "a, 界\n"], [0, "a, 界\n"]]],
  [["bbb"], [[1, "bbb\n"], [3, "bbb\n"]]],
] as const) {
  for (const [width, expected] of cases) {
    test(`ls comma boundary ${names.join(",")} at width ${width}`, async () => {
      const values = createCommandArguments(["-m", `-w${width}`]);
      assert.deepEqual(await list([...names], [], {}, { args: values.args, argumentValues: values }), {
        exitCode: 0, stdout: Buffer.from(expected), stderr: "",
      });
    });
  }
}

// Recorded GNU coreutils 9.4/9.10: strict fit and a minimum three-cell
// contribution per column, including the final column without a separator.
for (const layout of ["-C", "-x"]) {
  for (const [names, cases] of [
    [["aaaa", "bbbb"], [
      [9, "aaaa\nbbbb\n"],
      [10, "aaaa\nbbbb\n"],
      [11, "aaaa  bbbb\n"],
      [0, "aaaa  bbbb\n"],
    ]],
    [["axx", "bxx", "cxxxxxx", "dxx", "exxxxxxx", "fxxxxxxxx", "g"], [
      [46, layout === "-C" ? "axx  cxxxxxx  exxxxxxx   g\nbxx  dxx      fxxxxxxxx\n" : "axx  bxx  cxxxxxx  dxx  exxxxxxx  fxxxxxxxx\ng\n"],
      [48, layout === "-C" ? "axx  cxxxxxx  exxxxxxx   g\nbxx  dxx      fxxxxxxxx\n" : "axx  bxx  cxxxxxx  dxx  exxxxxxx  fxxxxxxxx\ng\n"],
      [49, "axx  bxx  cxxxxxx  dxx  exxxxxxx  fxxxxxxxx  g\n"],
      [0, "axx  bxx  cxxxxxx  dxx  exxxxxxx  fxxxxxxxx  g\n"],
    ]],
  ] as const) {
    for (const [width, expected] of cases) {
      test(`ls column fit ${layout} ${names.join(",")} at width ${width}`, async () => {
        assert.deepEqual(await list([...names], [layout, `-w${width}`, "-T0"]), {
          exitCode: 0, stdout: Buffer.from(expected), stderr: "",
        });
      });
    }
  }
}

test("ls tab sizes control padding and literal tab widths", async () => {
  assert.equal((await list(["aaa", "b", "c"], ["-x", "-T4"])).stdout.toString(), "aaa\t b\tc\n");
  assert.equal((await list(["aaa", "b", "c"], ["-x", "--tabsize=0"])).stdout.toString(), "aaa  b  c\n");
  assert.equal((await list(["a\tb", "cc"], ["-x", "-T4", "-w8"])).stdout.toString(), "a\tb\ncc\n");
  for (const arg of ["--tabsize=-1", "-Tbad", "--tabsize=", "--tabsize=9007199254740992"]) {
    const result = await list(["a"], [arg]);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout.length, 0);
    assert.ok(result.stderr.includes("tab"));
  }
});

test("ls dired emits UTF-8 byte ranges and recursive directory ranges", async () => {
  const fs = byteNameFileSystem();
  await mkdirFusePath(fs, "/d/sub", { recursive: true });
  await writeFuseFile(fs, "/d/é", new Uint8Array());
  await symlinkFusePath(fs, "é", "/d/link");
  const result = await list([], ["-lDR", "--time-style=+X", "."], {}, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const lines = result.stdout.toString().split("\n");
  const ranges = (tag: string) => {
    const positions = lines.find(line => line.startsWith(tag))!.slice(tag.length).trim().split(" ").map(Number);
    return positions.filter((_, index) => index % 2 === 0).map((start, index) => result.stdout.subarray(start, positions[index * 2 + 1]).toString());
  };
  assert.deepEqual(ranges("//DIRED//"), ["link", "sub", "é"]);
  assert.deepEqual(ranges("//SUBDIRED//"), [".", "./sub"]);
  assert.ok(lines.includes("//DIRED-OPTIONS// --quoting-style=literal"));
  assert.ok(lines[0]!.startsWith("  .:"));
  const invalid = await list(["a"], ["-lD", "--zero"]);
  assert.equal(invalid.exitCode, 2);
  assert.equal(invalid.stdout.length, 0);
  assert.ok(invalid.stderr.includes("incompatible"));
});

test("ls hyperlinks use sandbox absolute paths and do not affect column widths", async () => {
  const linked = (name: string, url: string) => `\x1b]8;;file:///d/${url}\x07${name}\x1b]8;;\x07`;
  assert.deepEqual(await list(["a b", "é"], ["--hyperlink=always", "-x", "-w8", "-T0"]), {
    exitCode: 0, stdout: Buffer.from(`${linked("a b", "a%20b")}\n${linked("é", "%c3%a9")}\n`), stderr: "",
  });
  assert.deepEqual(await list(["a b", "é"], ["--hyperlink=always", "-x", "-w9", "-T0"]), {
    exitCode: 0, stdout: Buffer.from(`${linked("a b", "a%20b")}  ${linked("é", "%c3%a9")}\n`), stderr: "",
  });
  for (const arg of ["--hyperlink=auto", "--hyperlink=never"]) {
    assert.deepEqual(await list(["a"], [arg]), { exitCode: 0, stdout: Buffer.from("a\n"), stderr: "" });
  }
  assert.equal((await list(["a"], ["--hyperlink=bad"])).exitCode, 2);
});

test("ls retains non-UTF-8 names and escapes or hides invalid bytes", async () => {
  const name = Buffer.from([0x61, 0xff, 0xc3, 0xa9]);
  assert.deepEqual(await list([name, "ok"], ["--zero"]), {
    exitCode: 0, stdout: Buffer.concat([name, Buffer.from("\0ok\0")]), stderr: "",
  });
  assert.equal((await list([name], ["-b"])).stdout.toString(), "a\\377é\n");
  assert.equal((await list([name], ["-q"])).stdout.toString(), "a?é\n");
  assert.equal((await list([name], ["--hyperlink"])).stdout.toString(), "\x1b]8;;file:///d/a%ff%c3%a9\x07a�é\x1b]8;;\x07\n");
});

// Recorded GNU coreutils 9.4/9.10 output: operand bytes identify the file,
// including when a distinct UTF-8 replacement-character neighbor exists.
test("ls preserves raw filename operands through option parsing and rendering", async () => {
  const raw = Buffer.from("ff", "hex"), missingNeighbor = Buffer.from("78ff", "hex");
  const names = [raw, missingNeighbor, "�", "é", "a", Buffer.from("2dff", "hex")];
  for (const [args, expected] of [
    [[missingNeighbor], "78ff0a"],
    [[raw], "ff0a"],
    [["-Q", missingNeighbor], Buffer.from('"x\\377"\n').toString("hex")],
    [["--zero", missingNeighbor], "78ff00"],
    [[Buffer.from("é")], "c3a90a"],
    [[Buffer.from("a")], "610a"],
    [["--", Buffer.from("2dff", "hex")], "2dff0a"],
    [[raw, "-w", "80", "-U", "�", missingNeighbor, raw], "ff0aefbfbd0a78ff0aff0a"],
    [[Buffer.from("2e2fff", "hex")], "2e2fff0a"],
    [[Buffer.from("2f642fff", "hex")], "2f642fff0a"],
  ] as const) {
    const argumentValues = createCommandArguments(args.map(arg => typeof arg === "string" ? arg : shellValueFromBytes(arg)));
    assert.deepEqual(await list(names, [], {}, { args: argumentValues.args, argumentValues }), {
      exitCode: 0, stdout: Buffer.from(expected, "hex"), stderr: "",
    });
  }
});

test("ls raw operands select their own metadata and recursive directory", async () => {
  const fs = byteNameFileSystem();
  const raw = Buffer.from([255]), path = new BytePath(Buffer.from([47, 100, 47, 255]));
  await mkdirFusePath(fs, "/d");
  await mkdirFusePath(fs, path);
  await writeFuseFile(fs, new BytePath(Buffer.from([47, 100, 47, 255, 47, 97])), new Uint8Array());
  await writeFuseFile(fs, "/d/�", Buffer.from("neighbor"));
  await symlinkFusePath(fs, raw, new BytePath(Buffer.from([47, 100, 47, 254])));
  const ino = (await statFusePath(fs, path)).ino;
  for (const [args, expected] of [
    [["-di", raw], Buffer.concat([Buffer.from(`${ino} `), raw, Buffer.from("\n")])],
    [["-R", raw], Buffer.concat([raw, Buffer.from(":\na\n")])],
    [["-HR", Buffer.from([254])], Buffer.from([254, 58, 10, 97, 10])],
  ] as const) {
    const argumentValues = createCommandArguments(args.map(arg => typeof arg === "string" ? arg : shellValueFromBytes(arg)));
    assert.deepEqual(await list([], [], {}, { fs, args: argumentValues.args, argumentValues }), {
      exitCode: 0, stdout: expected, stderr: "",
    });
  }
});

test("ls missing raw operand diagnostics retain its bytes", async () => {
  const argumentValues = createCommandArguments([shellValueFromBytes(Buffer.from([255]))]);
  const result = await list(["�"], [], {}, { args: argumentValues.args, argumentValues });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout.length, 0);
  assert.ok(result.stderr.includes("\\377"), result.stderr);
  assert.ok(!result.stderr.includes("�"), result.stderr);
});

test("ls raw names retain metadata, recursion, and symlink targets", async () => {
  const fs = byteNameFileSystem();
  const dir = Buffer.from([47, 100, 47, 255]);
  await mkdirFusePath(fs, new BytePath(dir), { recursive: true });
  await writeFuseFile(fs, new BytePath(Buffer.concat([dir, Buffer.from("/leaf")])), new Uint8Array());
  await symlinkFusePath(fs, Buffer.from([255]), "/d/link");
  const result = await list([], ["-lRb", "--time-style=+X"], {}, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.toString().includes(" link -> \\377\n"));
  assert.ok(result.stdout.toString().includes("./\\377:\n"));
  assert.ok(result.stdout.toString().includes(" X leaf\n"));
});

test("ls new output forms preserve output and directory limits", async () => {
  for (const args of [["--zero"], ["--hyperlink"], ["-lD", "--time-style=+X"], ["-xT4"]]) {
    const result = await list([Buffer.from([255]), "ok"], args, { limits: { maxOutputBytes: 1 } });
    assert.notEqual(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.length, 0);
    assert.ok(result.stderr.includes("output limit"), result.stderr);
  }
  const result = await list([Buffer.from([255]), "ok"], ["--zero"], { limits: { maxDirectoryEntries: 1 } });
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("EFBIG"), result.stderr);
});


test("ls keeps distinct invalid names and never matches them via replacement characters", async () => {
  const names = [Buffer.from([255]), Buffer.from([254]), "�", "ÿ"];
  const result = await list(names, ["--zero", "--ignore=ÿ", "--ignore=�"]);
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from([254, 0, 255, 0]), stderr: "" });
  assert.equal((await list([Buffer.from([255])], ["-Q"])).stdout.toString(), '"\\377"\n');
  assert.equal((await list([Buffer.from([255])], ["--quoting-style=shell"])).stdout[0], 255);
  const ambiguous = await list(["a"], ["--hid"]);
  assert.equal(ambiguous.exitCode, 2);
  assert.ok(ambiguous.stderr.includes("ambiguous"));
});

test("ls hyperlink ranges exclude classification suffixes in every layout", async () => {
  const fs = byteNameFileSystem();
  await mkdirFusePath(fs, "/d/sub", { recursive: true });
  for (const args of [["-Fp"], ["-FpC"], ["-Fpm"]]) {
    const result = await list([], [...args, "--hyperlink=always"], {}, { fs });
    assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from("\x1b]8;;file:///d/sub\x07sub\x1b]8;;\x07/\n"), stderr: "" });
  }
});
