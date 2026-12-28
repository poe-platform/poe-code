import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createXanCommand } from "./index.js";

// Small reference cases from medialab/xan 807eac771c03d94fb27811d6bd9837e5dc69543e.
async function run(args: string[], input: string, limits = {}, fs = createMemoryFuseFileSystem()) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createXanCommand({ limits }).execute({
    command: "xan", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs, stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { ...result, stdout, stderr };
}

for (const [args, input, stdout] of [
  ...JSON.parse(readFileSync(new URL("./chart-cases.json", import.meta.url), "utf8")) as [string[], string, string][],
  [["fill"], "a,b\n1,\n,2\n,\n", "a,b\n1,\n1,2\n1,2\n"],
  [["fill", "-s", "b", "-v", "NA"], "a,b\n,\n1,2\n", "a,b\n,NA\n1,2\n"],
  [["transform", "name", "upper(name)"], "name,n\nbob,2\n", "name,n\nBOB,2\n"],
  [["explode", "colors"], "name,colors\nMary,yellow\nJohn,blue|orange\nJack,\n", "name,colors\nMary,yellow\nJohn,blue\nJohn,orange\nJack,\n"],
  [["explode", "a,b", "--pad"], "a,b\nx|y,1\n", "a,b\nx,1\ny,\n"],
  [["implode", "colors"], "name,colors\nMary,yellow\nJohn,blue\nJohn,orange\nMary,red\n", "name,colors\nMary,yellow\nJohn,blue|orange\nMary,red\n"],
  [["unpivot", "jan,feb", "-N", "month", "-V", "count"], "dept,jan,feb\ncars,1,2\n", "dept,month,count\ncars,jan,1\ncars,feb,2\n"],
  [["pivot", "year", "first(population)"], "city,year,population\nAmsterdam,2010,1065\nAmsterdam,2020,1158\nSeattle,2000,564\nSeattle,2020,738\n", "city,2010,2020,2000\nAmsterdam,1065,1158,\nSeattle,,738,564\n"],
  [["transform", "name,city", "upper(_)"], "name,city\nbob,rome\n", "name,city\nBOB,ROME\n"],
  [["pivot"], "dept,name,value\ncars,Jan,1\ncars,Feb,2\n", "dept,Jan,Feb\ncars,1,2\n"],
  [["eval", "2 * (3 + 4)"], "", "14\n"],
  [["eval", "upper(name)", "-H", "name", "-R", "bob"], "", "BOB\n"],
  [["run", "search -s category tape | count"], "category,n\ntape,1\nbook,2\ntape,3\n", "2\n"],
  [["run", "xan select name | xan count"], "name,n\nbob,2\n", "1\n"],
  [["sample", "5"], "n\n1\n2\n", "n\n1\n2\n"],
  [["shuffle"], "n\n1\n", "n\n1\n"],
  [["window", "row_number() as row, lag(n) as previous, lead(n) as next, cumsum(n) as total"], "n\n1\n2\n3\n", "n,row,previous,next,total\n1,1,,2,1\n2,2,1,3,3\n3,3,2,,6\n"],
  [["window", "cumsum(n) as total", "-g", "group"], "group,n\na,1\nb,4\na,2\n", "group,n,total\na,1,1\nb,4,4\na,2,3\n"],
  [["tokenize", "words", "text", "--sep", "|"], "n,text\n1,le chat mange\n2,la souris\n3,\n", "n,tokens\n1,le|chat|mange\n2,la|souris\n3,\n"],
  [["vocab", "corpus", "--sep", "|"], "tokens\ncat|dog|cat\ncat|rabbit\n", "doc_count,token_count,distinct_token_count,average_doc_len\n2,5,3,2.5\n"],
  [["vocab", "doc", "--sep", "|"], "tokens\ncat|dog|cat\ncat|rabbit\n", "doc,token_count,distinct_token_count\n0,3,2\n1,2,2\n"],
  [["matrix", "count", "a", "b", "-w", "weight"], "a,b,weight\none,deux,1\none,trois,5\ntwo,un,2\none,deux,7\n", ",one,two\ndeux,8,\ntrois,5,\nun,,2\n"],
  [["network", "edgelist", "source", "target", "-f", "nodelist", "--degrees"], "source,target\nA,B\nB,C\n", "node,degree,in_degree,out_degree\nA,1,0,1\nB,2,1,1\nC,1,1,0\n"],
  [["tokenize", "sentences", "text"], "id,text\n1,Hi. Bye!\n", "id,sentence\n1,Hi.\n1,Bye!\n"],
  [["tokenize", "paragraphs", "text"], "id,text\n1,\"one\ntwo\"\n", "id,paragraph\n1,one\n1,two\n"],
  [["select", "name"], "name,n\nbob,2\n", "name\nbob\n"],
] as [string[], string, string][]) {
  test(`CSV command family: ${args.join(" ")}`, async () => {
    assert.deepEqual(await run(args, input), { exitCode: 0, stdout, stderr: "" });
  });
}


test("window lag preserves commas in a quoted fallback", async () => {
  assert.deepEqual(await run(["window", 'lag(a, 1, "none,missing") as adjacent'], "a\n1\n2\n"), {
    exitCode: 0, stdout: 'a,adjacent\n1,"none,missing"\n2,1\n', stderr: "",
  });
});

for (const name of ["lag", "lead"]) {
  test(`window ${name} decodes quoted fallback literals without changing input bytes`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = new TextEncoder().encode("a\n1\n2\n");
    await writeFuseFile(fs, "/input.csv", input);
    try {
      // Recorded native reference bytes for the first six cases; extra escapes
      // follow the existing expression language. No native executable is needed.
      for (const [literal, cell] of [
        ['"none"', "none"],
        ['"none,missing"', '"none,missing"'],
        ['"none(missing)"', "none(missing)"],
        ['"aucun,β"', '"aucun,β"'],
        ['"can\'t"', "can't"],
        [String.raw`"a\"b"`, '"a""b"'],
        [String.raw`'can\'t,stop'`, '"can\'t,stop"'],
        [String.raw`"end\\"`, "end\\"],
        [String.raw`"a\"),b"`, '"a""),b"'],
        ['"line\\nnext\\r\\t\\0\\`"', '"line\nnext\r\t\0`"'],
        ["`none,missing`", '"none,missing"'],
        ['""', ""],
      ]) {
        const stdout = name === "lag" ? `a,adjacent\n1,${cell}\n2,1\n` : `a,adjacent\n1,2\n2,${cell}\n`;
        assert.deepEqual(await run(["window", `${name}(a, 1, ${literal}) as adjacent`, "/input.csv"], "", {}, fs),
          { exitCode: 0, stdout, stderr: "" }, literal);
        assert.deepEqual(await readFuseFile(fs, "/input.csv"), input);
      }
    } finally { await fs.destroy(); }
  });

  test(`window ${name} rejects malformed fallback literals`, async () => {
    for (const literal of ['"missing', String.raw`"missing\"`, "'missing", String.raw`"bad\q"`, '"one" "two"']) {
      const result = await run(["window", `${name}(a, 1, ${literal}) as adjacent`], "a\n1\n2\n");
      assert.equal(result.exitCode, 1, literal);
      assert.equal(result.stdout, "", literal);
      assert.match(result.stderr, /unterminated window expression|unsupported string escape|expected a window fallback literal/, literal);
    }
  });
}

test("window quoted fallbacks preserve grouped boundaries and multiple expressions", async () => {
  assert.deepEqual(await run(["window", String.raw`lag(a, 1, "none,missing") as previous, lead(a, 1, "a\"b") as next`, "-g", "group"],
    "group,a\nx,1\ny,4\nx,2\n"), {
    exitCode: 0, stderr: "",
    stdout: 'group,a,previous,next\nx,1,"none,missing",2\ny,4,"none,missing","a""b"\nx,2,1,"a""b"\n',
  });
});

test("window quoted fallbacks remain subject to command limits", async () => {
  const expression = 'lag(a, 1, "none,missing") as previous, lead(a, 1, "none,missing") as next';
  for (const [limit, value] of [["maxSelectorBytes", 32], ["maxSelectorNodes", 1], ["maxWork", 64], ["maxRetainedBytes", 128]] as const) {
    const result = await run(["window", expression], "a\n1\n2\n", { [limit]: value });
    assert.equal(result.exitCode, 1, limit);
    assert.equal(result.stdout, "", limit);
    assert.equal(result.stderr, limit === "maxWork" ? "" : `xan window: ${limit} limit exceeded\n`);
  }
});

test("bisect reads virtual files, supports exact bounds, and preserves numeric order", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.csv", new TextEncoder().encode("n,name\n2,a\n10,b\n10,c\n20,d\n"));
  for (const [flags, stdout] of [
    [[], "n,name\n10,b\n10,c\n20,d\n"],
    [["-S"], "n,name\n10,b\n10,c\n"],
    [["-E"], "n,name\n20,d\n"],
  ] as [string[], string][]) assert.deepEqual(await run(["bisect", "-N", ...flags, "n", "10", "/input.csv"], "", {}, fs), { exitCode: 0, stdout, stderr: "" });
  assert.equal((await run(["bisect", "n", "10"], "n\n10\n")).exitCode, 1);
  assert.equal((await run(["bisect", "-S", "-E", "n", "10", "/input.csv"], "", {}, fs)).exitCode, 1);
});

test("sampling and shuffling retain headers and complete records", async t => {
  const random = Math.random;
  t.after(() => { Math.random = random; });
  Math.random = () => 0;
  assert.deepEqual(await run(["sample", "2"], "n\n1\n2\n3\n"), { exitCode: 0, stdout: "n\n3\n2\n", stderr: "" });
  assert.deepEqual(await run(["shuffle"], "n\n1\n2\n3\n"), { exitCode: 0, stdout: "n\n2\n3\n1\n", stderr: "" });
  assert.equal((await run(["sample", "0"], "n\n1\n")).exitCode, 1);
});

test("new families share work, output and retained-memory limits", async () => {
  for (const args of [["fill"], ["shuffle"], ["sample", "1"], ["window", "cumsum(n)"], ["pivot", "n", "count()"], ["unpivot", "n"]]) {
    for (const limits of [{ maxWork: 30 }, { maxOutputBytes: 2 }, { maxRetainedBytes: 30 }]) {
      assert.equal((await run(args, "n\n1\n2\n3\n", limits)).exitCode, 1, JSON.stringify({ args, limits }));
    }
  }
  assert.equal((await run(["run", "select n | select n | count"], "n\n1\n2\n", { maxInputBytes: 8 })).exitCode, 1);
  assert.equal((await run(["heatmap", "-A", "-W", "1000000"], "label,n\na,1\n", { maxRetainedBytes: 10000 })).exitCode, 1);
  assert.equal((await run(["plot", "x", "y", "--cols", "1000000"], "x,y\n1,1\n", { maxRetainedBytes: 10000 })).exitCode, 1);
});

test("pipelines stay within xan and use the supplied filesystem", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.csv", new TextEncoder().encode("name,n\nbob,2\n"));
  await writeFuseFile(fs, "/steps.xan", new TextEncoder().encode("# local pipeline\nselect name |\n count\n"));
  assert.deepEqual(await run(["run", "-f", "/steps.xan", "/input.csv"], "", {}, fs), { exitCode: 0, stdout: "1\n", stderr: "" });
  assert.equal((await run(["run", "echo hacked"], "", {}, fs)).exitCode, 1);
  assert.equal((await run(["run", "select name |"], "", {}, fs)).exitCode, 1);
  assert.deepEqual(await run(["fill", "/input.csv", "-o", "/output.csv"], "", {}, fs), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output.csv")), "name,n\nbob,2\n");
  assert.equal((await run(["fill", "/input.csv", "-o", "/input.csv"], "", {}, fs)).exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.csv")), "name,n\nbob,2\n");
});

// Recorded Xan 0.61.0 regex results, plus shlex escape controls.
for (const [search, input, count] of [
  [String.raw`-r "a\.b"`, "a.b\naxb\n", 1],
  [String.raw`-r 'a\.b'`, "a.b\naxb\n", 1],
  [String.raw`-r "\d"`, "1\na1\npath\\dir\n", 2],
  [String.raw`-r '\d'`, "1\na1\npath\\dir\n", 2],
  [String.raw`-r "\w"`, "a.b\naxb\n1\na1\npath\\dir\nplain\n", 6],
  [String.raw`-r '\w'`, "a.b\naxb\n1\na1\npath\\dir\nplain\n", 6],
  [String.raw`-r "path\\dir"`, "path\\dir\nplain\n", 0],
  [String.raw`-r 'path\\dir'`, "path\\dir\nplain\n", 1],
  [String.raw`"a\"b"`, '"a""b"\n', 1],
  [String.raw`"\$"`, "$\n", 1],
  ['"\\`"', "`\n", 1],
  [String.raw`"a\ b"`, "a\\ b\n", 1],
  [String.raw`"a\|b"`, "a\\|b\n", 1],
  [String.raw`"a\'b"`, "a\\'b\n", 1],
  [String.raw`a\ b`, "a b\nab\n", 1],
  [String.raw`-r a\\.b`, "a.b\naxb\n", 1],
  ['"a\\\nb"', "ab\na\\b\n", 1],
  ["a\\\nb", "ab\na\\b\n", 1],
] as const) {
  for (const file of [false, true]) test(`pipeline escapes (${file ? "file" : "inline"}): ${search}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const data = new TextEncoder().encode(`value\n${input}`);
      const script = new TextEncoder().encode(`search ${search} | count\n`);
      await writeFuseFile(fs, "/data.csv", data);
      if (file) await writeFuseFile(fs, "/script.xan", script);
      const args = file ? ["run", "-f", "/script.xan", "/data.csv"]
        : ["run", new TextDecoder().decode(script), "/data.csv"];
      assert.deepEqual(await run(args, "", {}, fs), { exitCode: 0, stdout: `${count}\n`, stderr: "" });
      assert.deepEqual(await readFuseFile(fs, "/data.csv"), data);
      if (file) assert.deepEqual(await readFuseFile(fs, "/script.xan"), script);
    } finally { await fs.destroy(); }
  });
}

test("new streaming output propagates cancellation without reading more input", async () => {
  const controller = new AbortController(), reason = new Error("stop");
  const values = createCommandArguments(["fill"]);
  let reads = 0;
  await assert.rejects(async () => createXanCommand().execute({
    command: "xan", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() { reads++; yield new TextEncoder().encode("n\n1\n"); reads++; yield new TextEncoder().encode("2\n"); } },
    stdout: { async write() { controller.abort(reason); } }, stderr: { async write() {} },
  }), error => error === reason);
  assert.equal(reads, 1);
});


test("plot rejects an unrepresentable tick interval without exhausting its work budget", async () => {
  const result = await run(["plot", "x", "y"], "x,y\n0,0\n1e-323,1\n", { maxWork: 5000 });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /plot range/);
});


test("help advertises every added command family", async () => {
  const result = await run(["--help"], "");
  assert.equal(result.exitCode, 0);
  for (const name of ["pivot", "unpivot", "window", "sample", "shuffle", "bisect", "transform", "fill", "explode", "implode", "plot", "hist", "heatmap", "tokenize", "vocab", "matrix", "network", "run", "eval"]) assert.ok(result.stdout.includes(name), name);
});

test("pipelines honor each stage's output delimiter", async () => {
  const result = await run(["run", "from -f json -D '\\t' | select -d '\\t' b"], '[{"a":1,"b":2}]');
  assert.deepEqual(result, { exitCode: 0, stdout: "b\n2\n", stderr: "" });
  assert.equal((await run(["run", "from -f json -D invalid"], '[{"a":1}]')).exitCode, 1);
});
