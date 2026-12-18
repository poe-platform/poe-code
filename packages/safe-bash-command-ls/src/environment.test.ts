import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, setattrFusePath } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createLsCommand, type LsCommandsOptions } from "./index.js";

async function list(args: string[], env: Record<string, string>, configuration: LsCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const name of ["a b", "c", "d"]) {
    await writeFuseFile(fs, `/${name}`, new Uint8Array());
    await setattrFusePath(fs, `/${name}`, { mtimeNs: 1577934245000000000n });
  }
  let stdout = "", stderr = "";
  const result = await createLsCommand(configuration).execute({
    command: "ls", args, fs, cwd: "/", env: { TZ: "UTC", LC_COLLATE: "C", ...env },
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// Recorded GNU coreutils 9.4 behavior; reference commands never run in tests.
test("ls uses TIME_STYLE as a default and command-line styles override it", async () => {
  for (const [args, env, date] of [
    [["-l", "c"], { TIME_STYLE: "long-iso" }, "2020-01-02 03:04"],
    [["-l", "c"], { TIME_STYLE: "+%s" }, "1577934245"],
    [["-l", "--time-style=+%Y", "c"], { TIME_STYLE: "invalid" }, "2020"],
    [["--full-time", "c"], { TIME_STYLE: "+%s" }, "2020-01-02 03:04:05.000000000 +0000"],
  ] satisfies [string[], Record<string, string>, string][]) {
    assert.deepEqual(await list(args, env), { exitCode: 0, stdout: `-rw-rw-rw- 1 0 0 0 ${date} c\n`, stderr: "" });
  }
  for (const TIME_STYLE of ["invalid", "", "+a\nb\nc"]) {
    const result = await list(["-l", "c"], { TIME_STYLE });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("time"), result.stderr);
    assert.deepEqual(await list(["c"], { TIME_STYLE }), { exitCode: 0, stdout: "c\n", stderr: "" });
  }
});

test("ls resolves LC_TIME independently and honors LC_ALL before LANG", async () => {
  for (const [env, month] of [
    [{ LC_TIME: "de_DE.UTF-8" }, "Januar"],
    [{ LANG: "fr_FR.UTF-8" }, "janvier"],
    [{ LANG: "fr_FR.UTF-8", LC_TIME: "de_DE.UTF-8" }, "Januar"],
    [{ LANG: "fr_FR.UTF-8", LC_TIME: "" }, "janvier"],
    [{ LC_ALL: "C", LC_TIME: "de_DE.UTF-8" }, "January"],
    [{ LC_ALL: "", LC_TIME: "de_DE.UTF-8" }, "Januar"],
  ] satisfies [Record<string, string>, string][]) {
    assert.deepEqual(await list(["-l", "--time-style=+%B", "c"], env), {
      exitCode: 0, stdout: `-rw-rw-rw- 1 0 0 0 ${month} c\n`, stderr: "",
    });
  }
  assert.equal((await list(["-l", "c"], { LC_TIME: "fr_FR.UTF-8" })).stdout, "-rw-rw-rw- 1 0 0 0 janv.  2  2020 c\n");
});

test("ls posix time styles select the default only in C and POSIX locales", async () => {
  for (const timeStyle of ["posix-long-iso", "posix-posix-long-iso", "posix-+%F"]) {
    for (const LC_TIME of ["C", "POSIX", "C.UTF-8", "en_US.UTF-8"]) {
      const date = LC_TIME === "C" || LC_TIME === "POSIX" ? "Jan  2  2020"
        : timeStyle.endsWith("%F") ? "2020-01-02" : "2020-01-02 03:04";
      for (const args of [["-l", "c"], ["-l", `--time-style=${timeStyle}`, "c"]]) {
        assert.deepEqual(await list(args, { LC_TIME, TIME_STYLE: timeStyle }), {
          exitCode: 0, stdout: `-rw-rw-rw- 1 0 0 0 ${date} c\n`, stderr: "",
        });
      }
    }
  }
  assert.equal((await list(["-l", "c"], { LC_ALL: "C", TIME_STYLE: "posix-invalid" })).exitCode, 0);
  assert.equal((await list(["-l", "c"], { LC_TIME: "C.UTF-8", TIME_STYLE: "posix-invalid" })).exitCode, 2);
});

test("ls uses QUOTING_STYLE with CLI precedence and warns for invalid defaults", async () => {
  for (const [args, QUOTING_STYLE, stdout] of [
    [["a b"], "shell", "'a b'\n"],
    [["c"], "shell-a", "'c'\n"],
    [["a b"], "c", '"a b"\n'],
    [["-N", "a b"], "c", "a b\n"],
    [["-b", "a b"], "c", "a\\ b\n"],
    [["--quoting-style=shell", "a b"], "c", "'a b'\n"],
  ] satisfies [string[], string, string][]) {
    assert.deepEqual(await list(args, { QUOTING_STYLE }), { exitCode: 0, stdout, stderr: "" });
  }
  for (const QUOTING_STYLE of ["bad", "", "sh"]) {
    assert.deepEqual(await list(["a b"], { QUOTING_STYLE }), {
      exitCode: 0, stdout: "a b\n", stderr: `ls: ignoring invalid value of environment variable QUOTING_STYLE: '${QUOTING_STYLE}'\n`,
    });
  }
});

test("ls uses COLUMNS for layout, ignores invalid defaults and lets -w override", async () => {
  for (const args of [["-m"], ["-C"], ["-x"]]) {
    const narrow = await list([...args, "-w5"], {});
    assert.deepEqual(await list(args, { COLUMNS: "5" }), narrow);
    assert.deepEqual(await list([...args, "-w80"], { COLUMNS: "5" }), await list(args, {}));
    for (const COLUMNS of ["", "0", "-1", "bad", "9007199254740992"]) {
      assert.deepEqual(await list(args, { COLUMNS }), await list(args, {}));
    }
  }
});

test("ls environment time formats retain output and format limits", async () => {
  for (const limits of [{ maxFormatWidth: 64 }, { maxOutputBytes: 64 }]) {
    const result = await list(["-l", "c"], { TIME_STYLE: "+%1000000000Y" }, { limits });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("format width limit exceeded"), result.stderr);
  }
});
