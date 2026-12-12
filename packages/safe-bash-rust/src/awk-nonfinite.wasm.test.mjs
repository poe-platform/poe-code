import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

const cases = [
  ["int input", "printf '1.5e309\\n-1.5e309\\n' | awk '{print int($1)}'", "+inf\n-inf\n"],
  // Arithmetic NaN signs depend on the host; all other output stays exact.
  ["math", `awk 'BEGIN {print sqrt(-1), log(0), log(-1)!=log(-1), exp(1000)}'`, /^[+-]nan -inf 1 \+inf\n$(?!\n)/],
  ["nested math", `awk 'BEGIN {x=exp(1000); print int(x), log(x), sin(x), cos(x), int(sqrt(-1))}'`, /^\+inf \+inf [+-]nan [+-]nan [+-]nan\n$(?!\n)/],
  ["concatenation", `awk 'BEGIN {x=exp(1000); print "value=" x, "value=" sqrt(-1)}'`, /^value=\+inf value=[+-]nan\n$(?!\n)/],
  ["float flags", `awk 'BEGIN {printf "%#f|%010f|%+g|%G|%.101g\\n", exp(1000), exp(1000), sqrt(-1), log(0), exp(1000)}'`, /^\+inf\| {6}\+inf\|[+-]nan\|-INF\|\+inf\n$(?!\n)/],
  ["signs and padding", `awk 'BEGIN {printf "%+08F|% 08e|%-8G!\\n", exp(1000), exp(1000), sqrt(-1)}'`, /^ {4}\+INF\| {4}\+inf\|[+-]NAN {4}!\n$(?!\n)/],
  ["string formatting", `awk 'BEGIN {printf "%s|%.2s|%8s\\n", exp(1000), log(0), sqrt(-1)}'`, /^\+inf\|-i\| {4}[+-]nan\n$(?!\n)/],
  ["explicit +nan", `awk 'BEGIN {x=strtonum("+nan"); printf "%g|%G|%8s|%+08F\\n", x, x, x, x}'`, "+nan|+NAN|    +nan|    +NAN\n"],
  ["explicit -nan", `awk 'BEGIN {x=strtonum("-nan"); printf "%g|%G|%8s|%+08F\\n", x, x, x, x}'`, "-nan|-NAN|    -nan|    -NAN\n"],
  ["format variables", `awk 'BEGIN {OFMT="%+G"; CONVFMT="%E"; x=exp(1000); print x, "value=" x}'`, "+inf value=+inf\n"],
  ["field spelling", "printf '1.5e309\\n' | awk '{print $1, int($1)}'", "1.5e309 +inf\n"],
  ["finite controls", `awk 'BEGIN {printf "%.1f|%.0e|%.6g\\n", 1.25, 2.5, 999999.5; print int(-1.9), sqrt(4)}'`, "1.2|2e+00|1e+06\n-1 2\n"],
  ...["d", "i", "u", "o", "x", "X"].map(format => [
    `nonfinite %${format}`, `awk 'BEGIN {print "before"; printf "%${format}", "1e999"; print "after"}'`,
    `before\n${format === "X" ? "+INF" : "+inf"}after\n`,
  ]),
  ["arithmetic overflow", `awk 'BEGIN {print "before"; x=1e308*1e308; print x==strtonum("+inf")}'`, "before\n1\n"],
  ["division by zero", `awk 'BEGIN {print "before"; print 1/0}'`, "before\n", 2, "awk: division by zero\n"],
];
for (const mode of ["substitution", "loop", "arithmetic-loop"]) {
  const pipeline = "printf '1.5e309\\n' | awk '{print int($1)}'";
  const source = mode === "substitution" ? `out=$(${pipeline})`
    : mode === "loop" ? `for i in 1 2; do out=$(${pipeline}); done`
    : `for ((i=0;i<2;i++)); do out=$(${pipeline}); done`;
  cases.push([mode, `${source}; printf '%s\\n' "$out"`, "+inf\n"]);
}
for (const piped of [false, true]) {
  const command = piped ? "cat <<< $j | awk '{print int($1)}'" : "awk '{print int($1)}' <<< $j";
  const body = `mut; x=$(${command}); printf '%s:%s\\n' "$?" "$x"`;
  for (const loop of [`for i in 1 2; do ${body}; done`, `i=0; while [ $i -lt 2 ]; do ${body}; i=$((i+1)); done`,
    `i=0; until [ $i -ge 2 ]; do ${body}; i=$((i+1)); done`, `for ((i=0;i<2;i++)); do ${body}; done`]) {
    cases.push([`function mutation piped=${piped} ${loop}`, `mut() { j=1e400; }; j=42; ${loop}`, "0:+inf\n0:+inf\n"]);
  }
}
for (const name of ["and", "or", "xor", "compl", "lshift", "rshift"]) {
  for (const value of ["-1", "+inf", "-inf", "+nan", "-nan"]) {
    const args = `strtonum("${value}")${name === "compl" ? "" : ",1"}`;
    cases.push([`bitwise ${name} ${value}`, `awk 'BEGIN{print "before"; print ${name}(${args})}'`,
      "before\n", 2, `awk: invalid argument in '${name}'\n`]);
  }
}
for (const runtime of ["TypeScript", "Rust"]) for (const [name, source, stdout, status = 0, stderr = ""] of cases) {
  test(`${runtime} awk nonfinite ${name}`, {skip: !WebAssembly.Suspending}, async () => {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    const shell = runtime === "TypeScript" ? new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands())
      : new RustWasmBash({cwd: "/", forceNative: true});
    try {
      const result = await shell.exec(source);
      assert.equal(result.exitCode, status);
      if (typeof stdout === "string") assert.equal(result.stdout, stdout);
      else assert.match(result.stdout, stdout);
      assert.equal(result.stderr, stderr);
      if (runtime === "Rust") {assert.equal(shell.forceNative, true); assert.equal(shell._companion, null);}
    } finally {await shell.dispose();}
  });
}
