import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createPagerCommand, evalSyncLess } from "./index.js";

async function run(t: TestContext, args: string[], name: "less" | "more" = "less", env: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let reads = 0;
  let stdout = "";
  let stderr = "";
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (...values) => { reads++; return lookup(...values); };
  const result = await createPagerCommand(name).execute({
    command: name, args, cwd: "/", env, fs,
    signal: new AbortController().signal,
    stdin: (async function* () { reads++; yield* toByteSource("skip\nmatch\ntail\n"); })(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr, reads };
}

// The noninteractive contract supports line/pattern selection, not arbitrary
// less commands, tag lookup or logfile output. Reject these before reading input.
for (const [args, diagnostic] of [
  [["-Y"], "unsupported option: -Y"],
  [["-NY"], "unsupported option: -Y"],
  [["--unknown"], "unsupported option: --unknown"],
  [["--unknown=value"], "unsupported option: --unknown=value"],
  [["+q"], "unsupported command: +q"],
  [["+"], "unsupported command: +"],
  [["-t", "TAG"], "unsupported option: -t"],
  [["-tTAG"], "unsupported option: -t"],
  [["-o", "FILE"], "unsupported option: -o"],
  [["-oFILE"], "unsupported option: -o"],
  [["-O", "FILE"], "unsupported option: -O"],
  [["--tag=TAG"], "unsupported option: --tag=TAG"],
  [["--log-file", "FILE"], "unsupported option: --log-file"],
  [["-p"], "pattern required after -p"],
  [["-Np"], "pattern required after -p"],
  [["--pattern"], "pattern required after --pattern"],
] satisfies [string[], string][]) {
  test(`less rejects ${args.join(" ")} without reading or emitting input`, async t => {
    assert.deepEqual(await run(t, args), {
      exitCode: 1, stdout: "", stderr: `less: ${diagnostic}\n`, reads: 0,
    });
  });
}

test("sync less defers invalid options before reading files", () => {
  for (const args of [["-p"], ["-Np"], ["--pattern"], ["-Y"], ["--unknown"], ["+q"], ["-t", "TAG"], ["-o", "FILE"]]) {
    assert.equal(evalSyncLess(new TextEncoder().encode("input\n"), args, () => {
      assert.fail("invalid options must not read operands");
    }), undefined, args.join(" "));
  }
});

for (const args of [["-p", "match"], ["-pmatch"], ["--pattern", "match"], ["--pattern=match"], ["+/match"], ["+2"]]) {
  test(`less preserves selection with ${args.join(" ")}`, async t => {
    assert.deepEqual(await run(t, args), {
      exitCode: 0, stdout: "match\ntail\n", stderr: "", reads: 1,
    });
  });
}

for (const args of [
  ["-FRX"], ["--quit-if-one-screen", "--RAW-CONTROL-CHARS", "--no-init"],
  ["--raw-control-chars", "--chop-long-lines"], ["-x4,8", "-z20", "-Pprompt"],
  ["-p", ""], ["--pattern="],
]) {
  test(`less accepts noninteractive options ${args.join(" ")}`, async t => {
    assert.deepEqual(await run(t, args), {
      exitCode: 0, stdout: "skip\nmatch\ntail\n", stderr: "", reads: 1,
    });
    assert.equal(evalSyncLess(new TextEncoder().encode("skip\nmatch\ntail\n"), args), "skip\nmatch\ntail\n");
  });
}

test("more retains line-count options and starting line selection", async t => {
  assert.deepEqual(await run(t, ["--lines=20", "-n10", "+2"], "more"), {
    exitCode: 0, stdout: "match\ntail\n", stderr: "", reads: 1,
  });
});

test("more accepts the numeric screen-length shorthand", async t => {
  assert.deepEqual(await run(t, ["-1"], "more"), {
    exitCode: 0, stdout: "skip\nmatch\ntail\n", stderr: "", reads: 1,
  });
});

test("the option terminator preserves option-like file operands", async t => {
  const result = await run(t, ["--", "-Y", "+G"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /less: -Y: ENOENT/u);
  assert.match(result.stderr, /less: \+G: ENOENT/u);
  assert.ok(result.reads > 0);
});

// less(1): -n/--line-numbers suppress numbering; -N/--LINE-NUMBERS enable it.
for (const [args, stdout] of [
  [["--line-numbers"], "skip\nmatch\ntail\n"],
  [["--LINE-NUMBERS"], "     1  skip\n     2  match\n     3  tail\n"],
  [["-n"], "skip\nmatch\ntail\n"],
  [["-N"], "     1  skip\n     2  match\n     3  tail\n"],
  [["-N", "--line-numbers"], "skip\nmatch\ntail\n"],
  [["--LINE-NUMBERS", "--line-numbers"], "skip\nmatch\ntail\n"],
  [["--line-numbers", "--LINE-NUMBERS"], "     1  skip\n     2  match\n     3  tail\n"],
  [["--LINE-NUMBERS", "-n"], "skip\nmatch\ntail\n"],
] satisfies [string[], string][]) {
  test(`less line numbering: ${args.join(" ")}`, async t => {
    assert.deepEqual(await run(t, args), { exitCode: 0, stdout, stderr: "", reads: 1 });
  });
  test(`sync less line numbering: ${args.join(" ")}`, () => {
    assert.equal(evalSyncLess(new TextEncoder().encode("skip\nmatch\ntail\n"), args), stdout);
  });
}

// less(1): supported long names accept unique prefixes; the initial letter
// selects the uppercase variant independently of the remaining letters.
for (const [args, stdout] of [
  [["--Line-numbers"], "     1  skip\n     2  match\n     3  tail\n"],
  [["--LINE-NUM"], "     1  skip\n     2  match\n     3  tail\n"],
  [["--LiNe-NuM"], "     1  skip\n     2  match\n     3  tail\n"],
  [["-N", "--line-num"], "skip\nmatch\ntail\n"],
  [["--Line-num", "--lINE-NUM"], "skip\nmatch\ntail\n"],
  [["--Raw-control", "--quit-at", "--Quiet"], "skip\nmatch\ntail\n"],
] satisfies [string[], string][]) {
  test(`less long option spelling: ${args.join(" ")}`, async t => {
    assert.deepEqual(await run(t, args), { exitCode: 0, stdout, stderr: "", reads: 1 });
  });
  test(`sync less long option spelling: ${args.join(" ")}`, () => {
    assert.equal(evalSyncLess(new TextEncoder().encode("skip\nmatch\ntail\n"), args), stdout);
  });
}

for (const name of ["less", "more"] as const) {
  test(`${name} shares long numbering aliases`, async t => {
    for (const option of ["--LINE-NUMBERS", "--Line-numbers", "--LINE-NUM"]) {
      assert.deepEqual(await run(t, [option], name), {
        exitCode: 0, stdout: "     1  skip\n     2  match\n     3  tail\n", stderr: "", reads: 1,
      });
    }
  });
  test(`${name} rejects ambiguous long options before stdin or file reads`, async t => {
    for (const option of ["--qui", "--Qui", ...(name === "more" ? ["--li"] : [])]) {
      for (const args of [[option], ["file", option]]) {
        assert.deepEqual(await run(t, args, name), {
          exitCode: 1, stdout: "", stderr: `${name}: ambiguous option: ${option}\n`, reads: 0,
        });
      }
    }
  });
}

test("sync less defers ambiguous options before file reads", () => {
  for (const option of ["--qui", "--Qui"]) {
    assert.equal(evalSyncLess(undefined, ["file", option], () => {
      assert.fail("ambiguous options must not read operands");
    }), undefined);
  }
});

test("LESS long aliases preserve command-line precedence", async t => {
  assert.deepEqual(await run(t, ["--line-num"], "less", { LESS: "--Line-numbers" }), {
    exitCode: 0, stdout: "skip\nmatch\ntail\n", stderr: "", reads: 1,
  });
});

test("abbreviated pattern options preserve argument case and equals signs", async t => {
  assert.deepEqual(await run(t, ["--Ignore-c", "--patt=MATCH"]), {
    exitCode: 0, stdout: "match\ntail\n", stderr: "", reads: 1,
  });
  assert.deepEqual(await run(t, ["--patt=match=missing"]), {
    exitCode: 1, stdout: "skip\nmatch\ntail\n", stderr: "less: Pattern not found\n", reads: 1,
  });
});
