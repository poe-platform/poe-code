import { mkdirFusePath, removeFusePath, renameFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { standardCommands } from "../../src/commands/index.js";
import { agentCommands } from "../../src/core.js";

for (const [producer, firstLine] of [
  ["seq 10000", "1\n"],
  ["sort f", "1\n"],
  ["tac f", "10000\n"],
  ["nl f", "     1\t1\n"],
] as const) {
  test(`${producer} exits silently with SIGPIPE when head closes the reader`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/f", new TextEncoder().encode(
      Array.from({ length: 10000 }, (_, index) => `${index + 1}\n`).join(""),
    ));
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    context.after(() => shell.dispose());
    const result = await shell.exec(`${producer} | head -1; echo "\${PIPESTATUS[@]}"`);
    assert.equal(result.stdout, `${firstLine}141 0\n`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    const pipefail = await shell.exec(`set -o pipefail; ${producer} | head -1`);
    assert.equal(pipefail.stdout, firstLine);
    assert.equal(pipefail.stderr, "");
    assert.equal(pipefail.exitCode, 141);
  });
}

test("find counts follow middle filenames across tenants and in-place renames", async context => {
  const tenants: { fs: ReturnType<typeof createMemoryFuseFileSystem>; shell: Shell }[] = [];
  for (const middleExtension of ["ts", "txt"]) {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work/sub", { recursive: true });
    for (let index = 0; index < 32; index++) {
      const extension = index === 0 || index === 31 ? "ts" : middleExtension;
      await writeFuseFile(fs, `/work/sub/f${String(index).padStart(2, "0")}.${extension}`, new Uint8Array());
    }
    const shell = new Shell({ fs: fs }).use(standardCommands());
    context.after(() => shell.dispose());
    tenants.push({ fs, shell });
  }
  const command = 'find /work/sub -name "*.ts" | wc -l';
  for (const [tenant, expected] of [[0, 32], [1, 2], [0, 32], [1, 2]] as const) {
    for (let run = 0; run < 3; run++) {
      const result = await tenants[tenant]!.shell.exec(command);
      assert.equal(result.stdout, `${expected}\n`);
      assert.deepEqual(result.stdoutBytes, new TextEncoder().encode(`${expected}\n`));
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    }
  }
  const { fs, shell } = tenants[0]!;
  for (const [from, to, expected] of [["ts", "txt", 2], ["txt", "ts", 32]] as const) {
    for (let index = 1; index < 31; index++) {
      const stem = `/work/sub/f${String(index).padStart(2, "0")}`;
      await renameFusePath(fs, `${stem}.${from}`, `${stem}.${to}`);
    }
    for (let run = 0; run < 3; run++) {
      const result = await shell.exec(command);
      assert.equal(result.stdout, `${expected}\n`);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    }
  }
});

test("alternating tenants never replay another filesystem's pipeline output", async () => {
  const tenants = await Promise.all(["ALPHA", "BRAVO"].map(async secret => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/data.txt", new TextEncoder().encode(`foo:${secret}\n${secret === "BRAVO" ? "bar:ONLY_BRAVO\n" : ""}${"x".repeat(1200)}\n`));
    return { fs, secret, shell: new Shell({ fs: fs }).use(standardCommands()) };
  }));
  try {
    for (let round = 0; round < 4; round++) for (const { shell, secret } of tenants) {
      await shell.exec("");
      const result = await shell.exec("grep foo /data.txt | cut -d: -f2 | sort");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, `${secret}\n`);
    }
    for (let round = 0; round < 3; round++) {
      await tenants[1]!.shell.exec("");
      const bravo = await tenants[1]!.shell.exec("grep bar /data.txt | cut -d: -f2 | sort");
      assert.equal(bravo.stdout, "ONLY_BRAVO\n");
      await tenants[0]!.shell.exec("");
      const alpha = await tenants[0]!.shell.exec("grep bar /data.txt | cut -d: -f2 | sort");
      assert.equal(alpha.stdout, "");
      assert.equal(alpha.exitCode, 0);
    }
    await writeFuseFile(tenants[0]!.fs, "/data.txt", new TextEncoder().encode(`foo:CHANGED\n${"x".repeat(1200)}\n`));
    assert.equal((await tenants[0]!.shell.exec("grep foo /data.txt | cut -d: -f2 | sort")).stdout, "CHANGED\n");
  } finally {
    await Promise.all(tenants.map(({ shell }) => shell.dispose()));
  }
});

for (const stages of ["sort | wc -c", "sort | cat | wc -c"]) {
  for (const changePipeline of [false, true]) {
    test(`pipeline byte counts follow distinct sources and ASTs (${stages}, change=${changePipeline})`, async context => {
      const encoder = new TextEncoder();
      const shells = await Promise.all([
        "alpha:1\n".repeat(200),
        "alpha:1\n".repeat(50) + "beta:2\n".repeat(150),
      ].map(async content => {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/data.txt", encoder.encode(content));
        const shell = new Shell({ fs: fs }).use(agentCommands());
        context.after(() => shell.dispose());
        return shell;
      }));
      const first = `grep alpha /data.txt | ${stages}`;
      const next = changePipeline ? `grep beta /data.txt | ${stages}` : first;
      // Keep each filesystem and its original file alive throughout A-B-A.
      // Changing the pipeline must not associate an earlier source with newer output.
      for (const [tenant, command, expected] of [
        [0, first, "1600\n"],
        [1, next, changePipeline ? "1050\n" : "400\n"],
        [0, next, changePipeline ? "0\n" : "1600\n"],
        [0, next, changePipeline ? "0\n" : "1600\n"],
      ] as const) {
        const result = await shells[tenant]!.exec(command);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, expected);
        assert.deepEqual(result.stdoutBytes, encoder.encode(expected));
      }
    });
  }
}

test("pipeline output follows A-B-A source buffer reuse", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(standardCommands());
  context.after(() => shell.dispose());
  const encoder = new TextEncoder();
  const a = encoder.encode(`match:SECRET_A\n${"x\n".repeat(600)}`);
  const b = encoder.encode(`match:SECRET_B\n${"y\n".repeat(600)}`);
  for (const [bytes, expected] of [[a, "SECRET_A\n"], [b, "SECRET_B\n"], [a, "SECRET_A\n"]] as const) {
    await writeFuseFile(fs, "/data.txt", bytes);
    await shell.exec("");
    const result = await shell.exec("grep match /data.txt | cut -d: -f2 | sort");
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    await removeFusePath(fs, "/data.txt");
  }
});

for (const content of ["match:café\n", "match:value\n".repeat(4096)]) {
  test(`grep fallback preserves pipeline stages and filesystem accounting (${content.length} characters)`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/data.txt", new TextEncoder().encode(content));
    assert.ok(fs.openSnapshot);
    const open = context.mock.method(fs as Required<Pick<typeof fs, "openSnapshot">>, "openSnapshot");
    const shell = new Shell({ fs: fs, limits: { maxFileSystemOperations: 32 } }).use(standardCommands());
    context.after(() => shell.dispose());
    for (let run = 0; run < 3; run++) {
      open.mock.resetCalls();
      const direct = await shell.exec("grep match /data.txt");
      assert.equal(open.mock.callCount(), 1);
      assert.equal(direct.stdout, content);
      assert.equal(direct.stderr, "");
      assert.equal(direct.exitCode, 0);
      await shell.exec("");
      open.mock.resetCalls();
      const result = await shell.exec("grep match /data.txt | cut -d: -f2 | sort");
      assert.equal(open.mock.callCount(), 1);
      assert.equal(result.stdout, content.split("match:").join(""));
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    }
    await assert.rejects(shell.exec("grep match /data.txt", { limits: { maxFileSystemOperations: 0 } }), /maxFileSystemOperations/);
  });
}

test("recursive find pipelines continue after asynchronous traversal", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/sub/dir/z_nested", { recursive: true });
  await writeFuseFile(fs, "/sub/dir/a.ts", new Uint8Array());
  await writeFuseFile(fs, "/sub/dir/z_nested/b.ts", new Uint8Array());
  const shell = new Shell({ fs: fs }).use(standardCommands());
  context.after(() => shell.dispose());
  for (let run = 0; run < 3; run++) {
    await shell.exec("");
    const result = await shell.exec('find /sub/dir -name "*.ts" | wc -l');
    assert.equal(result.stdout.trim(), "2");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  }
});

for (const [pipeline, expected] of [
  ["head -n 5", "/work/a.txt\n/work/sub/c.txt\n"],
  ["head -n 1", "/work/a.txt\n"],
  ["head -n 5 | wc -l", "2\n"],
] as const) {
  test(`recursive find completes downstream stages: ${pipeline}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work/sub", { recursive: true });
    await writeFuseFile(fs, "/work/a.txt", new TextEncoder().encode("alpha:1\n"));
    await writeFuseFile(fs, "/work/sub/c.txt", new TextEncoder().encode("alpha:2\n"));
    const shell = new Shell({ fs: fs }).use(agentCommands());
    context.after(() => shell.dispose());
    for (let run = 0; run < 3; run++) {
      const result = await shell.exec(`find /work -name '*.txt' | ${pipeline}`);
      assert.equal(result.stdout, expected);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    }
  });
}

test("repeated command execution preserves complete patterns, AWK context and strict jq booleans", async context => {
  const fs = createMemoryFuseFileSystem();
  const encoder = new TextEncoder();
  await mkdirFusePath(fs, "/rgdir");
  await writeFuseFile(fs, "/rgdir/item.txt", encoder.encode("foobar\n"));
  const data = encoder.encode(`a:b:10\n${"x:y:20\n".repeat(100)}`);
  await writeFuseFile(fs, "/data.txt", data);
  await writeFuseFile(fs, "/copy.txt", data);
  await writeFuseFile(fs, "/in.jsonl", encoder.encode([0, 1, "false", "true", true, false, null].map((ok, a) => JSON.stringify({ ok, a })).join("\n") + "\n"));
  const shell = new Shell({ fs: fs }).use(agentCommands());
  context.after(() => shell.dispose());
  for (let run = 0; run < 3; run++) {
    for (const [command, expected, status] of [
      ["rg -c foobar /rgdir", "/rgdir/item.txt:1\n", 0],
      ["rg -c fXXXXr /rgdir", "", 1],
      ["awk -F: '{ cnt++ } END { print cnt }' /data.txt", "101\n", 0],
      [String.raw`SECRET=tenant_A awk -F: '{ cnt++ } END { printf "%s %s %d\n", ENVIRON["SECRET"], FILENAME, cnt }' /data.txt`, "tenant_A /data.txt 101\n", 0],
      [String.raw`SECRET=tenant_B awk -F: '{ cnt++ } END { printf "%s %s %d\n", ENVIRON["SECRET"], FILENAME, cnt }' /copy.txt`, "tenant_B /copy.txt 101\n", 0],
      [`awk -F: '{ cnt++ } END { print cnt > "/result" }' /data.txt; cat /result; rm /result`, "101\n", 0],
      [`jq -c 'select(.ok == true) | {a}' /in.jsonl`, '{"a":4}\n', 0],
      [`jq -c 'select(.ok) | {a}' /in.jsonl`, '{"a":0}\n{"a":1}\n{"a":2}\n{"a":3}\n{"a":4}\n', 0],
    ] as const) {
      await shell.exec("");
      const result = await shell.exec(command);
      assert.equal(result.stdout, expected, command);
      assert.equal(result.stderr, "", command);
      assert.equal(result.exitCode, status, command);
    }
  }
});

test("find pipelines observe middle entry mutations and separate filesystems", async () => {
  const tenants = await Promise.all([32, 2].map(async count => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/data");
    for (let i = 0; i < 32; i++) await writeFuseFile(fs, `/data/${i === 0 || i === 31 || i < count - 1 ? "match" : "other"}${i}`, new Uint8Array());
    return { fs, count, shell: new Shell({ fs: fs }).use(standardCommands()) };
  }));
  try {
    const command = "find /data -name 'match*' | wc -l";
    for (let round = 0; round < 3; round++) for (const { shell, count } of tenants) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout.trim(), String(count));
    }
    await renameFusePath(tenants[0]!.fs, "/data/match10", "/data/other10");
    assert.equal((await tenants[0]!.shell.exec(command)).stdout.trim(), "31");
  } finally {
    await Promise.all(tenants.map(({ shell }) => shell.dispose()));
  }
});

test("repeated find and grep pipelines enforce byte and filesystem limits", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir/sub/nested", { recursive: true });
  for (let i = 0; i < 31; i++) {
    await writeFuseFile(fs, `/dir/sub/f${String(i).padStart(2, "0")}.txt`, new Uint8Array());
  }
  await writeFuseFile(fs, "/dir/sub/nested/extra.txt", new Uint8Array());
  await writeFuseFile(fs, "/data.txt", new TextEncoder().encode("match:value\n".repeat(128)));
  const shell = new Shell({ fs: fs }).use(standardCommands());
  context.after(() => shell.dispose());
  const find = "find /dir/sub -name '*.txt' | wc -l";
  for (let run = 0; run < 3; run++) {
    assert.equal((await shell.exec(find)).stdout, "32\n");
    await assert.rejects(shell.exec(find, { limits: { maxPipelineBytes: 5 } }), /maxPipelineBytes/);
    await assert.rejects(shell.exec(find, { limits: { maxFileSystemOperations: 1 } }), /maxFileSystemOperations/);
    const grep = "grep match /data.txt | cut -d: -f2 | sort";
    assert.equal((await shell.exec(grep)).stdout, "value\n".repeat(128));
    await assert.rejects(shell.exec(grep, { limits: { maxPipelineBytes: 5 } }), /maxPipelineBytes/);
    await assert.rejects(shell.exec(grep, { limits: { maxFileSystemOperations: 0 } }), /maxFileSystemOperations/);
  }
  for (let i = 0; i < 10; i++) await writeFuseFile(fs, `/dir/sub/nested/more_${i}.txt`, new Uint8Array());
  assert.equal((await shell.exec(find)).stdout, "42\n");
  await removeFusePath(fs, "/dir/sub/nested/extra.txt");
  assert.equal((await shell.exec(find)).stdout, "41\n");
});

for (const [command, bytes, output] of [
  ["printf abc | cat", 3, "abc"],
  ["printf abc | cat | cat", 6, "abc"],
  ["printf abc | cat; printf de | cat", 5, "abcde"],
  ["for i in 1 2; do printf abc | cat; done", 6, "abcabc"],
  ['echo "$(printf abc | cat)"', 3, "abc\n"],
  ["(printf abc >&2) |& cat", 3, "abc"],
  ["printf abc | cat > /out; cat /out", 3, "abc"],
] as const) test(`pipeline byte limit charges every edge: ${command}`, async context => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(standardCommands());
  context.after(() => shell.dispose());
  for (let run = 0; run < 2; run++) {
    const result = await shell.exec(command, { limits: { maxPipelineBytes: bytes } });
    assert.equal(result.stdout, output);
    assert.equal(result.exitCode, 0, result.stderr);
    await assert.rejects(shell.exec(command, { limits: { maxPipelineBytes: bytes - 1 } }), /maxPipelineBytes/);
  }
  // Terminal output consumes no pipeline quota; each exec starts a fresh ledger.
  assert.equal((await shell.exec("printf abc", { limits: { maxPipelineBytes: 0 } })).stdout, "abc");
});

for (const path of ["/large.txt", "/dir/large.txt"]) {
  for (const count of [8, 8192]) {
    for (const flag of ["-l", "-c"]) test(`pipeline preserves all stages: ${path}, ${count} lines, ${flag}`, async context => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/dir");
      const content = "match:value\n".repeat(count);
      await writeFuseFile(fs, path, new TextEncoder().encode(content));
      const shell = new Shell({ fs: fs }).use(standardCommands());
      context.after(() => shell.dispose());
      const command = `grep match ${path} | sort | wc ${flag}`;
      for (let run = 0; run < 2; run++) {
        await shell.exec("");
        const result = await shell.exec(command);
        assert.equal(result.stderr, "");
        assert.equal(result.exitCode, 0);
        assert.equal(result.stdout, `${flag === "-l" ? count : content.length}\n`);
      }
      await shell.exec("");
      await assert.rejects(shell.exec(command, { limits: { maxOutputBytes: 100 } }), /maxOutputBytes/);
    });
  }
}

for (const flag of ["-l", "-c"]) test(`warmed wc ${flag} enforces input admission`, async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir");
  await writeFuseFile(fs, "/dir/file", new Uint8Array());
  const shell = new Shell({ fs: fs }).use(standardCommands());
  context.after(() => shell.dispose());
  await shell.exec("");
  await assert.rejects(shell.exec(`find /dir -name '*' | wc ${flag}`, { limits: { maxInputBytes: 1 } }), /maxInputBytes/);
});

test("warmed pipelines count newlines from each byte-producing stage", async context => {
  const fs = createMemoryFuseFileSystem();
  const encoder = new TextEncoder();
  await writeFuseFile(fs, "/data.txt", encoder.encode(Array.from({ length: 60 }, (_, i) =>
    `${i % 3 === 0 ? "alpha" : "beta"}:val_${i}\n`).join("")));
  const shell = new Shell({ fs: fs }).use(agentCommands());
  context.after(() => shell.dispose());
  const cases = [
    ["grep '^alpha' /data.txt | cut -d: -f2 | wc -l", 20],
    ["grep alpha /data.txt | wc -l", 20],
    ["grep alpha /data.txt | cut -d: -f2 | wc -l", 20],
    ["grep alpha /data.txt | tr : '\\n' | wc -l", 40],
    ["grep alpha /data.txt | sort | wc -l", 20],
    ["grep alpha /data.txt | head -n 7 | wc -l", 7],
    ["grep alpha /data.txt | head -c 3 | wc -l", 0],
    ["grep absent /data.txt | cut -d: -f2 | wc -l", 0],
    ["grep alpha /data.txt | wc -l", 20],
  ] as const;
  for (let run = 0; run < 3; run++) {
    if (run === 1) await writeFuseFile(fs, "/data.txt", encoder.encode(Array.from({ length: 60 }, (_, i) =>
      `${i % 3 === 0 ? "alpha" : "beta"}:val_${i}\n`).join("") + "x".repeat(1200) + "\n"));
    for (const [command, expected] of cases) {
      await shell.exec("");
      const result = await shell.exec(command);
      assert.equal(result.stdout, `${expected}\n`, command);
      assert.equal(result.stderr, "", command);
      assert.equal(result.exitCode, 0, command);
    }
  }
});

test("missing grep input still executes downstream pipeline stages", async context => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(standardCommands());
  context.after(() => shell.dispose());
  for (let run = 0; run < 2; run++) {
    await shell.exec("");
    const result = await shell.exec("grep foo /nonexistent | wc -l");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "0\n");
    assert.match(result.stderr, /nonexistent/);
  }
});

for (const producer of ["grep foo /work/sub/missing.txt", "find /work/sub/missing -name '*.txt'"]) {
  for (const pipefail of [false, true]) test(`missing nested input preserves pipeline statuses: ${producer}, pipefail=${pipefail}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work/sub", { recursive: true });
    const shell = new Shell({ fs: fs }).use(agentCommands());
    context.after(() => shell.dispose());
    const command = `set ${pipefail ? "-o" : "+o"} pipefail; ${producer} | sort | wc -l`;
    const producerStatus = producer.startsWith("grep") ? 2 : 1;
    for (let run = 0; run < 3; run++) {
      const result = await shell.exec(command);
      assert.equal(result.stdout, "0\n");
      assert.match(result.stderr, /missing/);
      assert.equal(result.exitCode, pipefail ? producerStatus : 0);
      const statuses = await shell.exec(`${command}; printf "%s\\n" "\${PIPESTATUS[@]}"`);
      assert.equal(statuses.stdout, `0\n${producerStatus}\n0\n0\n`);
    }
  });
}

for (const [consumer, expected] of [
  ["wc -l", "8192\n"],
  ["head -n 2", "foo:value\nfoo:value\n"],
  ["sort | wc -l", "8192\n"],
  ["cut -d: -f2 | wc -c", `${8192 * 6}\n`],
  ["tr : '\\n' | wc -l", "16384\n"],
] as const) test(`large nested grep completes downstream ${consumer}`, async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/sub", { recursive: true });
  await writeFuseFile(fs, "/work/sub/large.txt", new TextEncoder().encode("foo:value\n".repeat(8192)));
  const shell = new Shell({ fs: fs }).use(agentCommands());
  context.after(() => shell.dispose());
  for (let run = 0; run < 3; run++) {
    const result = await shell.exec(`grep foo /work/sub/large.txt | ${consumer}`);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  }
});

for (const prefix of ["", "echo ready; "]) {
  for (const consumer of ["wc -l", "head -n 3"]) {
    for (const mutation of ["extensions", "names", "subdirectory"]) {
      test(`find pipeline observes recreated directory: ${prefix}${consumer}, ${mutation}`, async context => {
        const fs = createMemoryFuseFileSystem();
        const shell = new Shell({ fs: fs }).use(standardCommands());
        context.after(() => shell.dispose());
        const paths = Array.from({ length: 32 }, (_, index) =>
          `/work/dir/f${String(index + 1).padStart(2, "0")}.txt`);
        await mkdirFusePath(fs, "/work/dir", { recursive: true });
        for (const path of paths) await writeFuseFile(fs, path, new Uint8Array());
        const command = `${prefix}find /work/dir -name '*.txt' | ${consumer}`;
        const check = async (matches: string[]) => {
          for (let run = 0; run < 3; run++) {
            await shell.exec("");
            const result = await shell.exec(command);
            const output = consumer === "wc -l" ? `${matches.length}\n` : `${matches.toSorted().slice(0, 3).join("\n")}\n`;
            assert.equal(result.stdout, `${prefix ? "ready\n" : ""}${output}`);
            assert.equal(result.stderr, "");
            assert.equal(result.exitCode, 0);
          }
        };
        await check(paths);
        await removeFusePath(fs, "/work/dir", { recursive: true });
        await mkdirFusePath(fs, "/work/dir");
        const matches: string[] = [];
        for (let index = 0; index < paths.length; index++) {
          let path = paths[index]!;
          if (index > 0 && index < paths.length - 1) {
            if (mutation === "extensions") path = path.slice(0, -3) + "log";
            if (mutation === "names") path = path.replace("/f", "/g");
          }
          if (mutation === "subdirectory" && index === 1) {
            await mkdirFusePath(fs, path);
            matches.push(path);
            path += "/nested.txt";
          }
          await writeFuseFile(fs, path, new Uint8Array());
          if (path.endsWith(".txt")) matches.push(path);
        }
        await check(matches);
        if (mutation === "subdirectory") {
          const nested = `${paths[1]}/another.txt`;
          await writeFuseFile(fs, nested, new Uint8Array());
          matches.push(nested);
          await check(matches);
        }
      });
    }
  }
}

test("find pipeline observes directory recreation by shell write batches", async context => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(standardCommands());
  context.after(() => shell.dispose());
  for (const extension of ["txt", "log", "txt"]) {
    const writes = Array.from({ length: 32 }, (_, index) =>
      `echo x > /work/dir/f${String(index + 1).padStart(2, "0")}.${index === 0 || index === 31 ? "txt" : extension}`);
    const setup = await shell.exec(`rm -rf /work/dir; mkdir -p /work/dir\n${writes.join("\n")}`);
    assert.equal(setup.exitCode, 0, setup.stderr);
    await shell.exec("");
    for (let run = 0; run < 3; run++) {
      const result = await shell.exec('find /work/dir -name "*.txt" | wc -l');
      assert.equal(result.stdout, extension === "txt" ? "32\n" : "2\n");
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    }
  }
});
