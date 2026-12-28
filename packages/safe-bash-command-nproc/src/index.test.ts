import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments, type CommandArguments } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { createNprocCommand, type NprocCommandsOptions } from "./index.js";

async function runNproc(args: string[] | CommandArguments, env: Record<string, string> = {}, options: NprocCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  const stdoutPipe = createBytePipe();
  const stderrPipe = createBytePipe();
  const readAll = async (src: typeof stdoutPipe.readable) => {
    const chunks: Uint8Array[] = [];
    for await (const c of src) chunks.push(c);
    return Buffer.concat(chunks).toString("utf8");
  };
  const stdout = readAll(stdoutPipe.readable);
  const stderr = readAll(stderrPipe.readable);
  const cmd = createNprocCommand(options);
  const result = await cmd.execute({
    command: "nproc",
    ...(Array.isArray(args) ? { args } : { args: args.args, argumentValues: args }),
    cwd: "/",
    env,
    fs,
    stdin: createBytePipe().readable,
    stdout: stdoutPipe.writable,
    stderr: stderrPipe.writable,
    signal: new AbortController().signal,
  });
  await stdoutPipe.close();
  await stderrPipe.close();
  return {
    exitCode: result.exitCode,
    stdout: await stdout,
    stderr: await stderr,
  };
}

test("nproc default, --all, --ignore, and OMP env vars", async () => {
  assert.equal((await runNproc([])).stdout, "4\n");
  assert.equal((await runNproc(["--ignore=1"])).stdout, "3\n");
  assert.equal((await runNproc(["--ignore=10"])).stdout, "1\n");
  assert.equal((await runNproc([], { OMP_NUM_THREADS: "8" })).stdout, "8\n");
  assert.equal((await runNproc([], { OMP_NUM_THREADS: "8", OMP_THREAD_LIMIT: "6" })).stdout, "6\n");
  assert.equal((await runNproc(["--all"], { OMP_NUM_THREADS: "8" })).stdout, "4\n");
  assert.equal((await runNproc(["--ignore=abc"])).exitCode, 1);
  assert.match((await runNproc(["--version"])).stdout, /Sandbox VFS-ish\/GNU/);
});

// GNU coreutils 9.7 accepts unique long-option prefixes and permutes options
// before operands by default. Processor counts and informational text remain
// those of the sandbox profile.
test("nproc accepts unique long-option prefixes", async () => {
  for (const [args, stdout] of [
    [["--a"], "4\n"],
    [["--al"], "4\n"],
    [["--all"], "4\n"],
    [["--a", "--i=2"], "2\n"],
    [["--ign", "2"], "6\n"],
  ] as const) {
    assert.deepEqual(await runNproc([...args], { OMP_NUM_THREADS: "8" }), {
      exitCode: 0, stdout, stderr: "",
    });
  }
  for (const [prefix, full] of [["--h", "--help"], ["--v", "--version"]] as const) {
    const expected = await runNproc([full]);
    assert.equal(expected.exitCode, 0);
    assert.equal(expected.stderr, "");
    assert.ok(expected.stdout.length > 0);
    assert.deepEqual(await runNproc([prefix]), expected);
  }
});

test("nproc processes options after operands before reporting extra operands", async () => {
  for (const option of ["--help", "--h", "--version", "--v"]) {
    assert.deepEqual(await runNproc(["operand", option]), await runNproc([option]));
  }
  assert.deepEqual(await runNproc(["first", "--all", "second"]), {
    exitCode: 1, stdout: "", stderr: "nproc: extra operand 'first'\nTry 'nproc --help' for more information.\n",
  });
  assert.deepEqual(await runNproc(["operand", "--unknown"]), {
    exitCode: 1, stdout: "", stderr: "nproc: unrecognized option '--unknown'\nTry 'nproc --help' for more information.\n",
  });
});

test("nproc preserves option terminators and POSIX operand ordering", async () => {
  for (const [args, env, operand] of [
    [["--", "--help"], {}, "--help"],
    [["operand", "--", "--help"], {}, "operand"],
    [["operand", "--help"], { POSIXLY_CORRECT: "" }, "operand"],
    [["-"], {}, "-"],
  ] as const) {
    assert.deepEqual(await runNproc([...args], env), {
      exitCode: 1, stdout: "", stderr: `nproc: extra operand '${operand}'\nTry 'nproc --help' for more information.\n`,
    });
  }
  assert.deepEqual(await runNproc(["-", "--help"]), await runNproc(["--help"]));
});

test("nproc validates abbreviated option arguments", async () => {
  for (const [args, stderr] of [
    [["--i"], "nproc: option '--i' requires an argument\nTry 'nproc --help' for more information.\n"],
    [["--ign=bad"], "nproc: invalid number: 'bad'\n"],
    [["--i", "--help"], "nproc: invalid number: '--help'\n"],
    [["--a=1"], "nproc: option '--a' doesn't allow an argument\nTry 'nproc --help' for more information.\n"],
    [["--help=yes"], "nproc: option '--help' doesn't allow an argument\nTry 'nproc --help' for more information.\n"],
    [["--=1"], "nproc: unrecognized option '--=1'\nTry 'nproc --help' for more information.\n"],
    [["--alll"], "nproc: unrecognized option '--alll'\nTry 'nproc --help' for more information.\n"],
  ] as const) {
    assert.deepEqual(await runNproc([...args]), { exitCode: 1, stdout: "", stderr });
  }
});

test("nproc checks the argument budget before informational options", async () => {
  assert.deepEqual(await runNproc(["operand", "--h"], {}, { limits: { maxArgumentBytes: 9 } }), {
    exitCode: 1, stdout: "", stderr: "nproc: argument budget exceeded\n",
  });
});

// Recorded GNU coreutils 9.7 result: --ignore=' 2 ' with OMP_NUM_THREADS=7
// fails without stripping either space from the invalid-number diagnostic.
test("nproc rejects trailing whitespace in --ignore while accepting leading whitespace and plus", async () => {
  for (const value of [" 2 ", "2 ", "2\t", "2\n", "2\r", "2\r\n", "2\v", "2\f"]) {
    for (const args of [[`--ignore=${value}`], ["--ignore", value]]) {
      assert.deepEqual(await runNproc(args, { OMP_NUM_THREADS: "7" }, { processors: 1 }), {
        exitCode: 1, stdout: "", stderr: `nproc: invalid number: '${value}'\n`,
      });
    }
  }
  for (const value of ["2", "+2", " 2", " +2", "\t\n\r\v\f2"]) {
    for (const args of [[`--ignore=${value}`], ["--ignore", value]]) {
      assert.deepEqual(await runNproc(args, { OMP_NUM_THREADS: "7" }, { processors: 1 }), {
        exitCode: 0, stdout: "5\n", stderr: "",
      });
    }
  }
});

// Recorded GNU coreutils 9.4 and 9.12 results, LC_ALL=C and OMP_NUM_THREADS=7.
// Only C whitespace may precede the optional plus and decimal digits.
for (const [prefix, accepted] of [
  ["", true], [" ", true], ["\t", true], ["\n", true],
  ["\v", true], ["\f", true], ["\r", true], ["\u0085", false],
  ["\u00a0", false], ["\u1680", false], ["\u2000", false], ["\u2003", false],
  ["\u2028", false], ["\u2029", false], ["\u202f", false], ["\u205f", false],
  ["\u3000", false], ["\ufeff", false],
] as const) {
  for (const form of ["equals", "separate"]) {
    test(`nproc --ignore ${form} with leading ${JSON.stringify(prefix)}`, async () => {
      for (const number of ["2", "+2"]) {
        const value = prefix + number;
        const args = form === "equals" ? [`--ignore=${value}`] : ["--ignore", value];
        assert.deepEqual(await runNproc(args, { LC_ALL: "C", OMP_NUM_THREADS: "7" }), accepted
          ? { exitCode: 0, stdout: "5\n", stderr: "" }
          : { exitCode: 1, stdout: "", stderr: `nproc: invalid number: '${value}'\n` });
      }
    });
  }
}

// GNU coreutils 9.7 on 64-bit platforms uses unsigned long counts. gnulib
// parse_omp_threads requires a digit after whitespace and saturates overflow.
test("nproc preserves unsigned 64-bit counts and exact subtraction", async () => {
  for (const [args, env, stdout] of [
    [["--ignore=9007199254740991"], {}, "1\n"],
    [["--ignore=9007199254740992"], {}, "1\n"],
    [["--ignore=18446744073709551615"], {}, "1\n"],
    [["--ignore=+1"], {}, "3\n"],
    [[], { OMP_NUM_THREADS: "9007199254740992" }, "9007199254740992\n"],
    [[], { OMP_NUM_THREADS: "9007199254740993" }, "9007199254740993\n"],
    [["--ignore=9007199254740991"], { OMP_NUM_THREADS: "9007199254740993" }, "2\n"],
    [[], { OMP_NUM_THREADS: "18446744073709551615" }, "18446744073709551615\n"],
    [[], { OMP_NUM_THREADS: "18446744073709551616" }, "18446744073709551615\n"],
    [[], { OMP_NUM_THREADS: "18446744073709551615", OMP_THREAD_LIMIT: "9007199254740993" }, "9007199254740993\n"],
    [["--all"], { OMP_NUM_THREADS: "9007199254740993" }, "4\n"],
  ] as const) {
    assert.deepEqual(await runNproc([...args], env), { exitCode: 0, stdout, stderr: "" });
  }
  const overflow = "18446744073709551616";
  assert.deepEqual(await runNproc([`--ignore=${overflow}`]), {
    exitCode: 1, stdout: "", stderr: `nproc: invalid number: '${overflow}'\n`,
  });
});

test("nproc requires OpenMP counts to start with a digit after whitespace", async () => {
  for (const [value, stdout] of [
    ["8", "8\n"], [" 8 ,2", "8\n"], ["+8", "4\n"], [" +8", "4\n"],
    ["0", "4\n"], ["-8", "4\n"], ["8x", "4\n"],
  ] as const) {
    assert.deepEqual(await runNproc([], { OMP_NUM_THREADS: value }), {
      exitCode: 0, stdout, stderr: "",
    });
  }
  assert.deepEqual(await runNproc([], { OMP_NUM_THREADS: "8", OMP_THREAD_LIMIT: "+2" }), {
    exitCode: 0, stdout: "8\n", stderr: "",
  });
});

// Recorded GNU coreutils 9.7 C-locale results with one available processor.
test("nproc ignores OpenMP counts surrounded by nonbreaking spaces", async () => {
  assert.deepEqual(await runNproc([], { OMP_NUM_THREADS: "\u00a07\u00a0" }, { processors: 1 }), {
    exitCode: 0, stdout: "1\n", stderr: "",
  });
  assert.deepEqual(await runNproc([], {
    OMP_NUM_THREADS: "11", OMP_THREAD_LIMIT: "\u00a03\u00a0",
  }, { processors: 1 }), { exitCode: 0, stdout: "11\n", stderr: "" });
});

test("nproc accepts only C-locale whitespace around the first OpenMP list value", async () => {
  for (const name of ["OMP_NUM_THREADS", "OMP_THREAD_LIMIT"]) {
    for (const whitespace of [" ", "\t", "\n", "\v", "\f", "\r", " \t\n\v\f\r"]) {
      for (const suffix of ["", ",\u00a09\u00a0"]) {
        assert.deepEqual(await runNproc([], { [name]: `${whitespace}3${whitespace}${suffix}` }), {
          exitCode: 0, stdout: "3\n", stderr: "",
        });
      }
    }
    for (const whitespace of ["\u00a0", "\u2003", "\u2028", "\ufeff"]) {
      for (const value of [`${whitespace}3`, `3${whitespace}`, `3${whitespace},2`, `3 ${whitespace} `]) {
        assert.deepEqual(await runNproc([], { [name]: value }), {
          exitCode: 0, stdout: "4\n", stderr: "",
        });
      }
    }
  }
});

test("nproc preserves virtual NPROC whitespace and first-list-value parsing", async () => {
  for (const value of ["\u00a07\u00a0", "\u00a07\u00a0,2"]) {
    for (const args of [[], ["--all"]]) {
      assert.deepEqual(await runNproc(args, { NPROC: value }), {
        exitCode: 0, stdout: "7\n", stderr: "",
      });
    }
  }
});

test("nproc bounds decimal BigInt conversions after validating the entire token", async (t) => {
  const bigint = t.mock.method(globalThis, "BigInt");
  const huge = "9".repeat(65_536);
  const zeros = "0".repeat(65_536);
  for (const name of ["NPROC", "OMP_NUM_THREADS", "OMP_THREAD_LIMIT"]) {
    for (const [value, stdout] of [
      [huge, name === "OMP_THREAD_LIMIT" ? "4\n" : "18446744073709551615\n"],
      [huge + "x", "4\n"],
      [zeros + "2", "2\n"],
      [zeros, "4\n"],
    ] as const) {
      bigint.mock.resetCalls();
      assert.deepEqual(await runNproc([], { [name]: value }), {
        exitCode: 0, stdout, stderr: "",
      });
      assert.ok(bigint.mock.calls.every(({ arguments: [value] }) =>
        typeof value !== "string" || value.length <= 20), `${name} converted an oversized token`);
    }
  }
  for (const value of [huge, huge + "x", zeros + "2", " +" + zeros + "2", " +" + zeros + "2 ", zeros]) {
    for (const args of [[`--ignore=${value}`], ["--ignore", value]]) {
      bigint.mock.resetCalls();
      assert.deepEqual(await runNproc(args), value.startsWith("9") || value.endsWith(" ") ? {
        exitCode: 1, stdout: "", stderr: `nproc: invalid number: '${value}'\n`,
      } : { exitCode: 0, stdout: value === zeros ? "4\n" : "2\n", stderr: "" });
      assert.ok(bigint.mock.calls.every(({ arguments: [value] }) =>
        typeof value !== "string" || value.length <= 20), "--ignore converted an oversized token");
    }
  }
});

test("nproc preserves unsigned-long boundaries with leading zeroes", async () => {
  for (const value of ["18446744073709551614", "18446744073709551615", "18446744073709551616"]) {
    for (const prefix of ["", "000"]) {
      for (const name of ["NPROC", "OMP_NUM_THREADS", "OMP_THREAD_LIMIT"]) {
        assert.deepEqual(await runNproc([], { NPROC: "18446744073709551615", [name]: prefix + value }), {
          exitCode: 0,
          stdout: `${value === "18446744073709551616" ? "18446744073709551615" : value}\n`,
          stderr: "",
        });
      }
      assert.deepEqual(await runNproc([`--ignore=+${prefix}${value}`], { NPROC: "18446744073709551615" }),
        value === "18446744073709551616" ? {
          exitCode: 1, stdout: "", stderr: `nproc: invalid number: '+${prefix}${value}'\n`,
        } : { exitCode: 0, stdout: "1\n", stderr: "" });
    }
  }
  assert.deepEqual(await runNproc(["--all"], {
    OMP_NUM_THREADS: "9".repeat(65_536), OMP_THREAD_LIMIT: "9".repeat(65_536),
  }), { exitCode: 0, stdout: "4\n", stderr: "" });
});

// GNU coreutils v9.7 src/nproc.c usage() and src/system.h
// emit_ancillary_info(), C locale; retain the sandbox profile description.
test("nproc help includes GNU ancillary documentation", async () => {
  assert.deepEqual(await runNproc(["--help"]), {
    exitCode: 0,
    stdout: `Usage: nproc [OPTION]...
Print the number of processing units available to the current process,
which may be less than the number of online processors (Sandbox VFS-ish/GNU).

      --all      print the number of installed processors
      --ignore=N  if possible, exclude N processing units
      --help     display this help and exit
      --version  output version information and exit

GNU coreutils online help: <https://www.gnu.org/software/coreutils/>
Report any translation bugs to <https://translationproject.org/team/>
Full documentation <https://www.gnu.org/software/coreutils/nproc>
or available locally via: info '(coreutils) nproc invocation'
`,
    stderr: "",
  });
});

test("nproc rejects oversized arguments without encoding them", async (t) => {
  const oversized = "é".repeat(128);
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  assert.deepEqual(await runNproc([oversized], {}, { limits: { maxArgumentBytes: 1 } }), {
    exitCode: 1, stdout: "", stderr: "nproc: argument budget exceeded\n",
  });
  assert.ok(encode.mock.calls.every(call => call.arguments[0] !== oversized));
});

// Recorded owned-carrier admission: raw FF and UTF-8 EF BF BD both project to
// U+FFFD, but only the one-byte token passes a one-byte argument budget.
test("nproc admits owned argument bytes before applying operand grammar", async () => {
  const raw = shellValueFromBytes(Uint8Array.of(0xff));
  const replacement = shellValueFromBytes(Uint8Array.of(0xef, 0xbf, 0xbd));
  for (const [values, maxArgumentBytes, admitted] of [
    [[raw], 1, true],
    [[replacement], 1, false],
    [[replacement], 3, true],
    [["--all", raw], 6, true],
    [["--all", raw], 5, false],
  ] as const) {
    assert.deepEqual(await runNproc(createCommandArguments(values), {}, {
      processors: 1, limits: { maxArgumentBytes },
    }), {
      exitCode: 1,
      stdout: "",
      stderr: admitted
        ? "nproc: extra operand '�'\nTry 'nproc --help' for more information.\n"
        : "nproc: argument budget exceeded\n",
    });
  }
});

test("nproc counts UTF-8 argument bytes exactly across arguments", async () => {
  for (const [operand, bytes] of [
    ["a", 1], ["é", 2], ["中", 3], ["😀", 4], ["\ud800", 3], ["\udc00", 3],
    ["\ud800a", 4], ["\ud800\ud800", 6],
  ] as const) {
    const args = ["--all", operand];
    assert.deepEqual(await runNproc(args, {}, { limits: { maxArgumentBytes: 5 + bytes } }), {
      exitCode: 1, stdout: "", stderr: `nproc: extra operand '${Buffer.from(operand).toString("utf8")}'\nTry 'nproc --help' for more information.\n`,
    });
    assert.deepEqual(await runNproc(args, {}, { limits: { maxArgumentBytes: 4 + bytes } }), {
      exitCode: 1, stdout: "", stderr: "nproc: argument budget exceeded\n",
    });
  }
  assert.deepEqual(await runNproc(["--all", "--ignore=1"], {}, { limits: { maxArgumentBytes: 15 } }), {
    exitCode: 0, stdout: "3\n", stderr: "",
  });
  assert.deepEqual(await runNproc(["--all", "--ignore=1"], {}, { limits: { maxArgumentBytes: 14 } }), {
    exitCode: 1, stdout: "", stderr: "nproc: argument budget exceeded\n",
  });
});

test("nproc uses only the first environment list value", async () => {
  const suffix = ",2".repeat(64);
  for (const name of ["OMP_NUM_THREADS", "OMP_THREAD_LIMIT", "NPROC"]) {
    for (const [first, stdout] of [["3", "3\n"], [" \t3 \t", "3\n"], ["", "4\n"], [" \t", "4\n"]]) {
      assert.deepEqual(await runNproc([], { [name]: first + suffix }), {
        exitCode: 0, stdout, stderr: "",
      });
    }
  }
  assert.deepEqual(await runNproc(["--ignore=10"], { OMP_NUM_THREADS: "3" + suffix }), {
    exitCode: 0, stdout: "1\n", stderr: "",
  });
});

test("nproc does not allocate entries for ignored environment list suffixes", async (t) => {
  const split = t.mock.method(String.prototype, "split");
  for (const entries of [64, 128, 256]) {
    const value = "3" + ",2".repeat(entries);
    assert.deepEqual(await runNproc([], { OMP_NUM_THREADS: value }), {
      exitCode: 0, stdout: "3\n", stderr: "",
    });
    assert.ok(split.mock.calls.filter(call => call.this === value).every(call => call.result !== undefined && call.result.length <= 1),
      `allocated unused entries for a suffix of ${entries} values`);
  }
});
