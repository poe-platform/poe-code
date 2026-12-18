import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDateCommand, type DateCommandsOptions } from "./index.js";
import { evalSyncDate } from "./date.js";

async function run(args: string[], options: DateCommandsOptions = {}, input = "", env: Record<string, string> = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createDateCommand({ clock() { assert.fail("unexpected clock read"); }, ...options }).execute({
    command: "date", args: values.args, argumentValues: values, cwd: "/", env,
    fs: { ...createMemoryFuseFileSystem(), async lookup() { assert.fail("unexpected file lookup"); } },
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// GNU coreutils 9.4 recorded option behavior; resolution uses the virtual clock contract.
test("resolution prints the configured clock precision without reading the clock", async () => {
  for (const [resolution, expected] of [[1, "0.000000001\n"], [1_000_000, "0.001000000\n"], [1_000_000_000, "1.000000000\n"]] as const) {
    const options = { clockResolutionNanoseconds: resolution };
    assert.deepEqual(await run(["--resolution"], options), { exitCode: 0, stdout: expected, stderr: "" });
    const command = createDateCommand({ ...options, clock() { assert.fail("unexpected clock read"); } });
    assert.equal(evalSyncDate(["--res"], undefined, command.execute), expected);
  }
  assert.deepEqual(await run(["--res"]), { exitCode: 0, stdout: "0.001000000\n", stderr: "" });
  assert.deepEqual(await run(["--resolution", "+%F %T %z"], {}, "", { TZ: "EST5" }),
    { exitCode: 0, stdout: "1969-12-31 19:00:00 -0500\n", stderr: "" });
  assert.deepEqual(await run(["--resolution", "-u", "-I"]), { exitCode: 0, stdout: "1970-01-01\n", stderr: "" });
});

test("resolution rejects competing inputs and attached values before touching inputs", async () => {
  for (const args of [["--resolution", "-d", "@0"], ["--res", "-f", "-"], ["--resolution", "-r", "/stamp"],
    ["--resolution", "-j", "-f", "%Y", "2024"], ["--res=yes"], ["--debug=yes"]]) {
    const result = await run(args);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.startsWith("date: "));
    assert.equal(evalSyncDate(args, undefined), undefined);
  }
});

test("GNU long options accept unique prefixes and equivalent aliases", async () => {
  for (const args of [["--da=@0", "--u", "+%s"], ["--dat", "@0", "--un", "+%s"], ["--uct", "--date=@0", "+%s"]]) {
    assert.deepEqual(await run(args), { exitCode: 0, stdout: "0\n", stderr: "" });
    assert.equal(evalSyncDate(args, undefined), "0\n");
  }
  assert.deepEqual(await run(["--rfc-2", "--da=@0", "--u"]),
    { exitCode: 0, stdout: "Thu, 01 Jan 1970 00:00:00 +0000\n", stderr: "" });
  assert.deepEqual(await run(["--fi=-", "--u", "+%s"], {}, "@0\n"), { exitCode: 0, stdout: "0\n", stderr: "" });
  for (const option of ["--d", "--r", "--rfc"]) {
    const result = await run([option]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("ambiguous"), result.stderr);
  }
  for (const option of ["--unknown", "--u=yes", "--da"]) assert.equal((await run([option])).exitCode, 1);
});

test("ISO date precision matches GNU 9.4 including rejection of auto", async () => {
  for (const option of ["-I", "-Id", "--iso=date"]) {
    assert.deepEqual(await run([option, "-u", "-d", "@0"]), { exitCode: 0, stdout: "1970-01-01\n", stderr: "" });
  }
  for (const option of ["-Iauto", "--iso-8601=auto"]) assert.equal((await run([option, "-d", "@0"])).exitCode, 1);
});

test("debug annotates virtual parsing on stderr without changing stdout", async () => {
  const args = ["--deb", "-d", "@0", "+%s"];
  const result = await run(args, {}, "", { TZ: "EST5" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "0\n");
  assert.ok(result.stderr.includes('date: input: "@0"\n'), result.stderr);
  assert.ok(result.stderr.includes('date: timezone: "EST5"\n'), result.stderr);
  assert.ok(result.stderr.includes("date: final: 0.000000000 (epoch-seconds)\n"), result.stderr);
  assert.ok(result.stderr.includes("1969-12-31 19:00:00 -05:00"), result.stderr);
  assert.ok(result.stderr.includes('date: output format: "%s"\n'), result.stderr);
  const command = createDateCommand({ clock() { assert.fail("unexpected clock read"); } });
  assert.equal(evalSyncDate(args, undefined, command.execute), undefined);
  assert.deepEqual(await run(args.slice(1)), { exitCode: 0, stdout: "0\n", stderr: "" });
});

test("debug covers invalid and streamed input while preserving batch status", async () => {
  const failed = await run(["--debug", "-d", "invalid\nvalue"]);
  assert.equal(failed.exitCode, 1);
  assert.equal(failed.stdout, "");
  assert.ok(failed.stderr.includes('date: input: "invalid\\nvalue"\n'), failed.stderr);
  const batch = await run(["--debug", "-f", "-", "+%s"], {}, "@0\ninvalid\n@1\n");
  assert.equal(batch.exitCode, 1);
  assert.equal(batch.stdout, "0\n1\n");
  assert.ok(batch.stderr.includes('date: input: "invalid"\n'), batch.stderr);
  assert.ok(batch.stderr.includes("date: final: 1.000000000 (epoch-seconds)\n"), batch.stderr);
});

test("new options preserve output limits", async () => {
  await assert.rejects(run(["--resolution"], { limits: { maxOutputBytes: 11 } }), { code: "EFBIG" });
  assert.equal((await run(["--res"], { limits: { maxOutputBytes: 12 } })).stdout, "0.001000000\n");
  await assert.rejects(run(["--debug", "-d", "@0"], { limits: { maxOutputBytes: 12 } }), { code: "EFBIG" });
});

test("debug output limits accumulate across streamed records", async () => {
  const args = ["--debug", "-f", "-", "+%s"];
  const result = await run(args, {}, "@0\n");
  const maxOutputBytes = new TextEncoder().encode(result.stdout + result.stderr).length;
  assert.deepEqual(await run(args, { limits: { maxOutputBytes } }, "@0\n"), result);
  await assert.rejects(run(args, { limits: { maxOutputBytes: maxOutputBytes - 1 } }, "@0\n"), { code: "EFBIG" });
  await assert.rejects(run(args, { limits: { maxOutputBytes } }, "@0\n@1\n"), { code: "EFBIG" });
});

test("debug UTC selection and virtual clock resolution remain observable", async () => {
  const result = await run(["--debug", "-u", "--res"], {}, "", { TZ: "EST5" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "0.001000000\n");
  assert.ok(result.stderr.includes('date: timezone: "UTC"\n'), result.stderr);
  assert.ok(result.stderr.includes("date: final: 0.001000000 (epoch-seconds)\n"), result.stderr);
});
