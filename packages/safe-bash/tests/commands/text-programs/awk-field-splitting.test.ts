import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../../src/shell/index.js";
import { standardCommands } from "../../../src/commands/index.js";
import { textProgramCommands } from "../../../src/commands/text-programs/index.js";
import { makeFileSystem, runVirtual } from "./helpers.js";

for (const nextFS of [":", "[ :]+", ""]) {
  test(`awk deferred fields use record-read FS after changing FS to ${JSON.stringify(nextFS)}`, async () => {
    const result = await runVirtual("awk", {
      args: [`{ FS = "${nextFS}"; print $1, NF }`], stdin: "a b:c\n",
    });
    assert.equal(result.exitCode, 0, result.stderr.toString());
    assert.equal(result.stdout.toString(), "a 2\n");
  });
}

test("awk captures each record's separator and applies changed FS to the next record", async () => {
  const result = await runVirtual("awk", {
    args: ['BEGIN { FS=":" } { FS="[ :]+"; print $1, NF }'], stdin: "a:b c\nd:e f\n",
  });
  assert.equal(result.exitCode, 0, result.stderr.toString());
  assert.equal(result.stdout.toString(), "a 2\nd 3\n");
});

for (const program of [
  "x=5000; y=x; x+=10; print x,y",
  "a[1]=5000; a[2]=a[1]; a[1]+=10; print a[1],a[2]",
  "x=5000; a[1]=x; x+=10; print x,a[1]",
  "a[1]=5000; x=a[1]; a[1]+=10; print a[1],x",
  "x=-5000; y=x; x-=10; print -x,-y",
  "x=1.5; y=x; x*=3340; print x,y*10000/3",
]) {
  test(`awk numeric assignments preserve aliases: ${program}`, async () => {
    const result = await runVirtual("awk", { args: [`BEGIN { ${program} }`] });
    assert.equal(result.exitCode, 0, result.stderr.toString());
    assert.equal(result.stdout.toString(), "5010 5000\n");
  });
}

for (const control of ["\r", "\v", "\f"]) {
  test(`awk default FS preserves ${JSON.stringify(control)} inside and at field boundaries`, async () => {
    const record = ` \t${control}a${control}b${control}\tc${control} \t`;
    const result = await runVirtual("awk", {
      args: [String.raw`{ printf "%d|%s|%s|%s\n", NF, $1, $2, $0 }`], stdin: `${record}\n`,
    });
    assert.equal(result.exitCode, 0, result.stderr.toString());
    assert.equal(result.stderr.length, 0);
    assert.equal(result.stdout.toString(), `2|${control}a${control}b${control}|c${control}|${record}\n`);
  });
}

for (const separator of ["", ', " "']) {
  test(`awk split with ${separator ? "explicit space" : "default FS"} separates only space, tab, and newline`, async () => {
    const result = await runVirtual("awk", {
      args: [String.raw`BEGIN {
        n=split(" \t\na\rb\tc\v\fd\r \t\n", fields${separator})
        printf "%d|%s|%s\n", n, fields[1], fields[2]
        print split(" \t\n", fields${separator}), split("", fields${separator})
      }`],
    });
    assert.equal(result.exitCode, 0, result.stderr.toString());
    assert.equal(result.stderr.length, 0);
    assert.equal(result.stdout.toString(), "2|a\rb|c\v\fd\r\n0 0\n");
  });
}

test("awk assigning a record preserves control bytes with default FS", async () => {
  const result = await runVirtual("awk", {
    args: [String.raw`BEGIN { $0=" \t\na\rb\tc\v\fd\r \t\n"; printf "%d|%s|%s\n", NF, $1, $2 }`],
  });
  assert.equal(result.exitCode, 0, result.stderr.toString());
  assert.equal(result.stdout.toString(), "2|a\rb|c\v\fd\r\n");
});

test("awk paragraph records split newlines while preserving other control bytes", async () => {
  const result = await runVirtual("awk", {
    args: [String.raw`BEGIN { RS="" } { printf "%d|%s|%s\n", NF, $1, $2 }`], stdin: " \ta\rb\nc\v\fd\r \t\n\n",
  });
  assert.equal(result.exitCode, 0, result.stderr.toString());
  assert.equal(result.stdout.toString(), "2|a\rb|c\v\fd\r\n");
});

test("awk shell pipelines preserve CRLF carriage returns in the last field and record", async () => {
  const shell = new Shell({ fs: (await makeFileSystem()).fuse!, cwd: "/work" }).use(standardCommands()).use(textProgramCommands());
  try {
    const result = await shell.exec(String.raw`printf 'alpha beta\r\n' | awk '{ printf "%d|%s|%s|%s\n", NF, $1, $2, $0 }'`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "2|alpha|beta\r|alpha beta\r\n", ""]);
  } finally { await shell.dispose(); }
});

test("awk explicit whitespace regex still splits carriage returns, vertical tabs, and form feeds", async () => {
  const result = await runVirtual("awk", {
    args: ["-F", "[[:space:]]+", "{ print NF, $1, $2, $3, $4 }"], stdin: "a\rb\vc\fd\n",
  });
  assert.equal(result.exitCode, 0, result.stderr.toString());
  assert.equal(result.stdout.toString(), "4 a b c d\n");
});

test("pooled AWK invocations charge defaults before an array disables reuse", async () => {
  for (const program of ["BEGIN { print 1 }", "BEGIN { print 1 }", "BEGIN { a[1]=1; print a[1] }"]) {
    const result = await runVirtual("awk", { args: [program] });
    assert.equal(result.exitCode, 0, result.stderr.toString());
    assert.equal(result.stdout.toString(), "1\n");
  }
});

test("pooled AWK field buffers have one invocation owner across reuse modes", async () => {
  for (const args of [["{ print $1 }"], ["{ print $2 }"], ["-v", "mode=1", "{ print $1,$2 }"]]) {
    const result = await runVirtual("awk", { args, stdin: args.length > 1 ? "fresh right\n" : "warm stale\n" });
    assert.equal(result.exitCode, 0, result.stderr.toString());
    assert.equal(result.stdout.toString(), args.length > 1 ? "fresh right\n" : args[0]!.includes("$1") ? "warm\n" : "stale\n");
  }
});
