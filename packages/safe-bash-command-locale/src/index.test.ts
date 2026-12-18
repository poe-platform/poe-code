import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createLocaleCommand, type LocaleCommandsOptions } from "./index.js";
import categoryCases from "./category-cases.json" with { type: "json" };
import profileCases from "./profile-cases.json" with { type: "json" };
import environmentCases from "./environment-cases.json" with { type: "json" };

async function runLocale(args: string[], env: Record<string, string> = {}, options: LocaleCommandsOptions = {}) {
  const stdout = createBytePipe();
  const stderr = createBytePipe();
  const cmd = createLocaleCommand(options);
  const res = await cmd.execute({
    command: "locale",
    args: createCommandArguments(args).args,
    cwd: "/",
    env,
    fs: createMemoryFuseFileSystem(),
    stdin: createBytePipe().readable,
    stdout: stdout.writable,
    stderr: stderr.writable,
    signal: new AbortController().signal,
  });
  await stdout.close();
  await stderr.close();
  const chunks: Uint8Array[] = [];
  for await (const c of stdout.readable) chunks.push(c);
  const errors: Uint8Array[] = [];
  for await (const c of stderr.readable) errors.push(c);
  return { exitCode: res.exitCode, stdout: Buffer.concat(chunks).toString("utf8"), stderr: Buffer.concat(errors).toString("utf8") };
}

test("locale prints active categories, supported locales (-a), charmaps (-m), and keyword queries", async () => {
  const def = await runLocale([], { LANG: "C.UTF-8", LC_CTYPE: "C" });
  assert.match(def.stdout, /LANG=C\.UTF-8/);
  assert.match(def.stdout, /LC_CTYPE=C\n/);
  assert.match(def.stdout, /LC_NUMERIC="C\.UTF-8"/);

  const all = await runLocale(["-a"]);
  assert.match(all.stdout, /C\.UTF-8/);
  assert.match(all.stdout, /POSIX/);

  assert.equal((await runLocale(["charmap"], { LC_ALL: "C" })).stdout, "ANSI_X3.4-1968\n");
  assert.equal((await runLocale(["charmap"], { LC_ALL: "C.UTF-8" })).stdout, "UTF-8\n");
  assert.equal((await runLocale(["-k", "charmap"], { LC_ALL: "C.UTF-8" })).stdout, 'charmap="UTF-8"\n');
});

// GNU glibc 2.39 locale-spec.c rejects unknown names and exits immediately.
for (const name of ["unknown", "toString", "constructor", "__proto__"]) {
  test(`locale stops at unknown name ${name}, preserving earlier output`, async () => {
    for (const prefix of [[], ["charmap"]]) {
      assert.deepEqual(await runLocale(["-k", ...prefix, name, "decimal_point"], { LC_ALL: "C" }), {
        exitCode: 1,
        stdout: prefix.length ? 'charmap="ANSI_X3.4-1968"\n' : "",
        stderr: `locale: unknown name "${name}"\n`,
      });
    }
  });
}

test("locale continues through recognized names", async () => {
  assert.deepEqual(await runLocale(["-k", "charmap", "decimal_point"], { LC_ALL: "C" }), {
    exitCode: 0,
    stdout: 'charmap="ANSI_X3.4-1968"\ndecimal_point="."\n',
    stderr: "",
  });
});

// Recorded with GNU glibc locale 2.39; native tools are not invoked by tests.
for (const { args, env, ...expected } of [...categoryCases, ...profileCases]) {
  test(`locale category data ${args.join(" ")} ${JSON.stringify(env)}`, async () => {
    assert.deepEqual(await runLocale(args, env as Record<string, string>), expected);
  });
}

test("locale keeps configured virtual profiles and defaults", async () => {
  assert.deepEqual(await runLocale(["currency_symbol", "grouping"], {}, { defaultLocale: "en_US.UTF-8" }), {
    exitCode: 0, stdout: "$\n3\n", stderr: "",
  });
  assert.deepEqual(await runLocale(["charmap"], { LANG: "custom.UTF-8" }, { locales: ["custom.UTF-8"] }), {
    exitCode: 0, stdout: "UTF-8\n", stderr: "",
  });
});

test("locale reports unsupported profiles for reports and information options", async () => {
  const initialErrors = "locale: Cannot set LC_CTYPE to default locale: No such file or directory\n"
    + "locale: Cannot set LC_MESSAGES to default locale: No such file or directory\n";
  for (const option of ["-a", "-m", "--help", "--version"]) {
    const result = await runLocale([option], { LC_ALL: "missing" });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, (await runLocale([option], { LC_ALL: "C" })).stdout);
    assert.equal(result.stderr, initialErrors + (option === "-a"
      ? "locale: Cannot set LC_COLLATE to default locale: No such file or directory\n" : ""));
  }
  const result = await runLocale([], { LC_ALL: "missing" });
  assert.equal(result.exitCode, 0);
  assert.ok(result.stdout.includes('LC_NUMERIC="missing"\n'));
  assert.equal(result.stderr, initialErrors + "locale: Cannot set LC_ALL to default locale: No such file or directory\n");
});

// Recorded with glibc 2.39; omit Ubuntu's additional LANGUAGE line to match upstream.
for (const { args, env, ...expected } of environmentCases) {
  test(`locale environment report ${JSON.stringify(env)}`, async () => {
    assert.deepEqual(await runLocale(args, env as Record<string, string>), expected);
  });
}

test("locale format switches without operands produce no output", async () => {
  for (const option of ["-k", "-c", "-ck", "--keyword-name", "--category-name"]) {
    assert.deepEqual(await runLocale([option], { LANG: "C" }), {
      exitCode: 0, stdout: "", stderr: "",
    });
  }
});

// GNU glibc 2.39 argp uses EX_USAGE (64) for option syntax errors.
for (const [option, stderr] of [
  ["--bad", "locale: unrecognized option '--bad'\n"],
  ["-z", "locale: invalid option -- 'z'\n"],
  ["--all-locales=yes", "locale: unrecognized option '--all-locales=yes'\n"],
]) {
  test(`locale returns usage status for ${option}`, async () => {
    assert.deepEqual(await runLocale([option!], { LC_ALL: "C" }), {
      exitCode: 64, stdout: "", stderr,
    });
  });
}

test("locale information options succeed", async () => {
  for (const option of ["--help", "-V"]) {
    const result = await runLocale([option], { LC_ALL: "C" });
    assert.equal(result.exitCode, 0);
    assert.notEqual(result.stdout, "");
    assert.equal(result.stderr, "");
  }
});

test("locale argument limits remain separate from option syntax errors", async () => {
  assert.deepEqual(await runLocale(["--bad"], { LC_ALL: "C" }, { limits: { maxArgumentBytes: 4 } }), {
    exitCode: 1, stdout: "", stderr: "locale: argument budget exceeded\n",
  });
});
