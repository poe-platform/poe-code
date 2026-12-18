import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createGetconfCommand, type GetconfCommandsOptions } from "./index.js";

async function runGetconf(args: string[], options: GetconfCommandsOptions = {}, env: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tmp", { recursive: true });
  const stdout = createBytePipe();
  const stderr = createBytePipe();
  const cmd = createGetconfCommand(options);
  const res = await cmd.execute({
    command: "getconf",
    args: createCommandArguments(args).args,
    cwd: "/",
    env,
    fs,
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

// glibc 2.39 posix/getconf.c accepts attached specifications and reports
// unknown specifications with status 2. The sandbox provides an LP64 profile.
test("getconf rejects unknown specifications", async () => {
  for (const args of [["-v", "nonsense", "ARG_MAX"], ["-vnonsense", "ARG_MAX"], ["-v", "", "ARG_MAX"]]) {
    const spec = args[0] === "-v" ? args[1] : "nonsense";
    assert.deepEqual(await runGetconf(args), {
      exitCode: 2, stdout: "", stderr: `getconf: unknown specification "${spec}"\n`,
    });
  }
});

test("getconf accepts attached and separate LP64 specifications", async () => {
  for (const spec of ["POSIX_V7_LP64_OFF64", "POSIX_V6_LP64_OFF64", "XBS5_LP64_OFF64"]) {
    for (const prefix of [["-v", spec], [`-v${spec}`]]) {
      assert.deepEqual(await runGetconf([...prefix, "ARG_MAX"]), {
        exitCode: 0, stdout: "2097152\n", stderr: "",
      });
      assert.deepEqual(await runGetconf([...prefix, "NAME_MAX", "/tmp"]), {
        exitCode: 0, stdout: "255\n", stderr: "",
      });
    }
  }
  assert.deepEqual(await runGetconf(["ARG_MAX"]), {
    exitCode: 0, stdout: "2097152\n", stderr: "",
  });
});

test("getconf rejects unavailable environments without using the host", async () => {
  assert.deepEqual(await runGetconf(["-vPOSIX_V7_ILP32_OFF32", "LONG_BIT"]), {
    exitCode: 2, stdout: "", stderr: 'getconf: unsupported specification "POSIX_V7_ILP32_OFF32"\n',
  });
  assert.deepEqual(await runGetconf(["-v"]), {
    exitCode: 1, stdout: "", stderr: "getconf: option requires an argument -- 'v'\n",
  });
});

test("getconf queries system and path variables and supports -a", async () => {
  assert.equal((await runGetconf(["PAGE_SIZE"])).stdout, "4096\n");
  assert.equal((await runGetconf(["_NPROCESSORS_ONLN"])).stdout, "4\n");
  assert.equal((await runGetconf(["NAME_MAX", "/tmp"])).stdout, "255\n");
  assert.equal((await runGetconf(["NAME_MAX", "/missing"])).exitCode, 3);
  assert.equal((await runGetconf(["UNKNOWN_VAR"])).exitCode, 2);
  assert.match((await runGetconf(["-a"])).stdout, /PAGE_SIZE/);
});

for (const name of ["OPEN_MAX", "ARG_MAX", "CLK_TCK", "NPROCESSORS_ONLN", "NPROCESSORS_CONF", "PAGE_SIZE", "PAGESIZE"]) {
  test(`getconf resolves _SC_${name} to the configured system value`, async () => {
    const options = { processors: 8, variables: { PAGE_SIZE: 8192, PAGESIZE: 8192, OPEN_MAX: 2048 } };
    const expected = await runGetconf([name], options);
    assert.equal(expected.exitCode, 0);
    assert.deepEqual(await runGetconf([`_SC_${name}`], options), expected);
  });
}

// GNU libc 2.39 posix/getconf.c accepts these path features without _POSIX_.
for (const [name, value] of [["CHOWN_RESTRICTED", "1"], ["NO_TRUNC", "1"], ["VDISABLE", "0"]] as const) {
  test(`getconf resolves ${name} to its configured POSIX path feature`, async () => {
    const canonical = `_POSIX_${name}`;
    for (const options of [{}, { variables: { [canonical]: 7 } }]) {
      const expected = await runGetconf([canonical, "/"], options);
      assert.deepEqual(expected, { exitCode: 0, stdout: `${options.variables ? 7 : value}\n`, stderr: "" });
      assert.deepEqual(await runGetconf([name, "/"], options), expected);
    }
    const missing = await runGetconf([canonical, "/missing"]);
    assert.deepEqual(missing, {
      exitCode: 3, stdout: "", stderr: "getconf: pathconf: /missing: No such file or directory\n",
    });
    assert.deepEqual(await runGetconf([name, "/missing"]), missing);
    for (const variable of [name, canonical]) {
      assert.deepEqual(await runGetconf([variable]), {
        exitCode: 1, stdout: "", stderr: `getconf: ${variable} requires a pathname\n`,
      });
    }
  });
}

test("getconf preserves explicit aliases and existing string/path prefixes", async () => {
  assert.equal((await runGetconf(["_SC_OPEN_MAX"], { variables: { _SC_OPEN_MAX: 42 } })).stdout, "42\n");
  assert.deepEqual(await runGetconf(["_CS_PATH"]), await runGetconf(["PATH"]));
  assert.deepEqual(await runGetconf(["_PC_NAME_MAX", "/tmp"]), await runGetconf(["NAME_MAX", "/tmp"]));
});

for (const name of ["LINK_MAX", "FILESIZEBITS", "_PC_LINK_MAX", "_POSIX_NO_TRUNC"]) {
  test(`getconf requires a pathname for ${name}`, async () => {
    assert.deepEqual(await runGetconf([name]), {
      exitCode: 1, stdout: "", stderr: `getconf: ${name} requires a pathname\n`,
    });
    assert.equal((await runGetconf([name, "/tmp"])).exitCode, 0);
    assert.equal((await runGetconf([name, "/missing"])).exitCode, 3);
  });
}

for (const name of ["ARG_MAX", "_SC_OPEN_MAX", "_CS_PATH"]) {
  test(`getconf rejects a pathname for ${name}`, async () => {
    for (const path of ["/tmp", "/missing"]) {
      assert.deepEqual(await runGetconf([name, path]), {
        exitCode: 1, stdout: "", stderr: `getconf: ${name} does not accept a pathname\n`,
      });
    }
  });
}

test("getconf keeps optional pathnames for common limits", async () => {
  for (const name of ["NAME_MAX", "PATH_MAX", "PIPE_BUF", "_PC_NAME_MAX", "_PC_PATH_MAX", "_PC_PIPE_BUF"]) {
    const expected = await runGetconf([name, "/tmp"]);
    assert.equal(expected.exitCode, 0);
    assert.deepEqual(await runGetconf([name]), expected);
  }
});

// Unknown configuration names must fail under the getconf package contract.
for (const name of ["toString", "constructor", "__proto__", "_SC_toString", "_CS_constructor", "_PC___proto__"]) {
  test(`getconf rejects inherited configuration property ${name}`, async () => {
    assert.deepEqual(await runGetconf([name]), {
      exitCode: 2, stdout: "", stderr: `getconf: Unrecognized variable \`${name}'\n`,
    });
  });
}

test("getconf accepts explicitly configured prototype names and empty values", async () => {
  const options = { variables: { toString: "configured", ["__proto__"]: 42, LFS_LIBS: "" } };
  for (const [name, value] of [["toString", "configured"], ["_SC_toString", "configured"], ["__proto__", "42"], ["LFS_LIBS", ""]] as const) {
    assert.deepEqual(await runGetconf([name], options), {
      exitCode: 0, stdout: `${value}\n`, stderr: "",
    });
  }
  assert.deepEqual(await runGetconf(["PAGE_SIZE"]), {
    exitCode: 0, stdout: "4096\n", stderr: "",
  });
});

// GNU libc 2.39 posix/getconf.c: %-35s names, error(2) for unknown
// variables, and error(3, errno, "pathconf: %s", path) for path failures.
test("getconf -a aligns values after a 35-column name field", async () => {
  const result = await runGetconf(["-a"], { variables: { CUSTOM_CONFIGURATION_NAME_LONGER_THAN_35: "value" } });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  const lines = result.stdout.split("\n");
  assert.ok(lines.includes("ARG_MAX                            2097152"));
  assert.ok(lines.includes("NAME_MAX                           255"));
  assert.ok(lines.includes("LFS_LIBS                           "));
  assert.ok(lines.includes("CUSTOM_CONFIGURATION_NAME_LONGER_THAN_35value"));
  assert.deepEqual(await runGetconf(["-a", "/tmp"]), await runGetconf(["-a"]));
});

test("getconf reports unknown variables before interpreting an optional pathname", async () => {
  for (const args of [["UNKNOWN_VAR"], ["UNKNOWN_VAR", "/missing"]]) {
    assert.deepEqual(await runGetconf(args), {
      exitCode: 2, stdout: "", stderr: "getconf: Unrecognized variable `UNKNOWN_VAR'\n",
    });
  }
});

test("getconf reports path failures with GNU status and diagnostic", async () => {
  assert.deepEqual(await runGetconf(["NAME_MAX", "/missing"]), {
    exitCode: 3, stdout: "", stderr: "getconf: pathconf: /missing: No such file or directory\n",
  });
  assert.deepEqual(await runGetconf(["NAME_MAX", "/tmp"]), {
    exitCode: 0, stdout: "255\n", stderr: "",
  });
  // The sandbox validates -a's pathname before producing any output.
  assert.deepEqual(await runGetconf(["-a", "/missing"]), {
    exitCode: 3, stdout: "", stderr: "getconf: pathconf: /missing: No such file or directory\n",
  });
});

test("getconf keeps C diagnostics without host translation catalogs", async () => {
  for (const env of [{ LC_ALL: "C" }, { LC_ALL: "C.UTF-8" },
    { LC_ALL: "fr_FR.UTF-8", LC_MESSAGES: "de_DE.UTF-8", LANG: "pl_PL.UTF-8", LANGUAGE: "de:fr" }]) {
    assert.deepEqual(await runGetconf(["UNKNOWN_VAR"], {}, env), {
      exitCode: 2, stdout: "", stderr: "getconf: Unrecognized variable `UNKNOWN_VAR'\n",
    });
  }
  assert.deepEqual(await runGetconf(["ARG_MAX"], { limits: { maxArgumentBytes: 1 } }), {
    exitCode: 1, stdout: "", stderr: "getconf: argument budget exceeded\n",
  });
});
