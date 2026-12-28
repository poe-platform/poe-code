import assert from "node:assert/strict";
import test from "node:test";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const flags of ["a", "ai", "au", "ar", "A", "Ai", "Au", "Ar"]) {
  for (const nounset of [false, true]) {
    for (const assigned of [false, true]) {
      const declaration = `declare -${flags} x${assigned ? "=()" : ""}`;
      test(`quoted at attributes retain declaration state: ${declaration}, nounset=${nounset}`, async t => {
        const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
        t.after(() => shell.dispose());
        const result = await shell.exec(`${nounset ? "set -u; " : ""}${declaration}; ` +
          'args L "${x[@]@a}" R; collected=("${x[@]@a}"); args "${#collected[@]}" L "${collected[@]}" R');
        const fields = assigned ? [] : [flags];
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, JSON.stringify(["L", ...fields, "R"]) +
          JSON.stringify([String(fields.length), "L", ...fields, "R"]));
      });
    }
  }
}

for (const [ifs, separator] of [
  ["unset IFS", " "],
  ["IFS=", ""],
  ["IFS=:,", ":"],
  ["IFS=💠:", "💠"],
] as const) {
  // Recorded GNU Bash 5.2/5.3 behavior: unassigned declarations retain flags,
  // assigned-empty arrays have no attribute fields, and populated arrays join them.
  for (const flags of ["a", "ai", "ar", "ax", "A", "Ai", "Ar", "Ax"]) {
    for (const nounset of [false, true]) {
      test(`quoted star attributes retain declaration state: ${flags}, ${ifs}, nounset=${nounset}`, async t => {
        const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
        t.after(() => shell.dispose());
        const result = await shell.exec(`${nounset ? "set -u; " : ""}${ifs}; ` +
          `declare -${flags} x y=() z=([2]=10 [5]=20); ` +
          'joined="${x[*]@a}"; args "${x[*]@a}" "before${x[*]@a}after" "$joined" "${x[@]@a}"; ' +
          'args "${y[*]@a}" "${y[@]@a}"; args "${z[*]@a}" "${z[@]@a}"');
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, JSON.stringify([flags, `before${flags}after`, flags, flags]) +
          JSON.stringify([""]) + JSON.stringify([`${flags}${separator}${flags}`, flags, flags]));
      });
    }
  }

  for (const [declaration, flags] of [
    ["x=(one 'two words' '')", ["a", "a", "a"]],
    ["x=([2]=one [100]='')", ["a", "a"]],
    ["declare -ai x=(10 20)", ["ai", "ai"]],
    ["declare -au x=(one two)", ["au", "au"]],
    ["declare -Ai x=([one]=10 [two]=20)", ["Ai", "Ai"]],
    ["x=()", []],
    ["declare -ai x=()", []],
    ["x=(one)", ["a"]],
    ["declare -i x=10", ["i"]],
    ["x=", [""]],
  ] as const) {
    test(`quoted star attributes join populated members: ${ifs}; ${declaration}`, async () => {
      const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
      try {
        const result = await shell.exec(`${ifs}; ${declaration}; ` +
          'joined="${x[*]@a}"; args "${x[*]@a}" "before${x[*]@a}after" "$joined" "${x[@]@a}"');
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const joined = flags.join(separator);
        assert.deepEqual(JSON.parse(result.stdout), [joined, `before${joined}after`, joined, ...flags]);
      } finally { await shell.dispose(); }
    });
  }
}

test("quoted star attributes charge the full joined expansion", async t => {
  const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
  const session = shell.createSession();
  t.after(async () => { await session.dispose(); await shell.dispose(); });
  const initialized = await session.exec(`IFS=💠; x=(${Array(128).fill("''").join(" ")})`);
  assert.equal(initialized.exitCode, 0, initialized.stderr);
  await assert.rejects(session.exec('args "${x[*]@a}"', { limits: { maxExpansionBytes: 512 } }),
    error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
  const recovered = await session.exec('args "${x[*]@a}"');
  assert.deepEqual([recovered.exitCode, recovered.stderr, recovered.stdout],
    [0, "", JSON.stringify([Array(128).fill("a").join("💠")])]);
});

for (const [declaration, expected] of [
  ["declare -ai x=([2]=10 [5]=20)", "2 ai\n5 ai\n"],
  ["declare -ai x=(10 20)", "0 ai\n1 ai\n"],
  ["declare -ai x=([2]=10)", "2 ai\n"],
] as const) {
  test(`quoted array attributes preserve key pairing: ${declaration}`, async () => {
    const { shell } = setup();
    try {
      const result = await shell.exec(`set -u; ${declaration}; ` +
        'keys=("${!x[@]}"); flags=("${x[@]@a}"); for i in "${!keys[@]}"; do say "${keys[i]} ${flags[i]}"; done');
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
    } finally { await shell.dispose(); }
  });
}

for (const [source, expected] of [
  ['declare -ai x=(10 20); flags=("${x[@]@a}"); args "${#flags[@]}" "${flags[@]}"', ["2", "ai", "ai"]],
  ['declare -ai x=([2]=10 [5]=20); args "${x[@]@a}"', ["ai", "ai"]],
  ['declare -a x=([2]="" [5]=""); args "${x[@]@a}"', ["a", "a"]],
  ['declare -Ai x=([one]=10 [two]=20); args "${x[@]@a}"', ["Ai", "Ai"]],
  ['declare -ai x=(); args "${x[@]@a}"', []],
  ['set -u; declare -ai x=(); args "${x[@]@a}"', []],
  ['declare -ai x; args "${x[@]@a}"', ["ai"]],
  ['declare -ai x; args "before${x[@]@a}after"', ["beforeaiafter"]],
  ['declare -ai x; declare -n ref=x; args "${ref[@]@a}"', ["ai"]],
  ['set -u; declare -ai x=([2]=10); unset "x[2]"; collected=("${x[@]@a}"); args L "${x[@]@a}" R "${#collected[@]}" "${collected[@]}"', ["L", "R", "0"]],
  ['set -u; declare -Ai x=([one]=10); unset "x[one]"; collected=("${x[@]@a}"); args L "${x[@]@a}" R "${#collected[@]}" "${collected[@]}"', ["L", "R", "0"]],
  ['args "${missing[@]@a}"', []],
  ['declare -ai x=(); args "before${x[@]@a}after"', ["beforeafter"]],
  ['declare -ai x=(10 20); args "before${x[@]@a}after"', ["beforeai", "aiafter"]],
  ['declare -ai x=([2]=10 [5]=20); args "${x[2]@a}" "${x[5]@a}"', ["ai", "ai"]],
  ['declare -i x=10; args "${x@a}" "${x[@]@a}"', ["i", "i"]],
  ['x=; args "${x[@]@a}"', [""]],
  ['declare -ai x=(10 20); declare -n ref=x; args "${ref[@]@a}"', ["ai", "ai"]],
  ['declare -ai x=(10 20); IFS=i; args "${x[@]@a}"', ["ai", "ai"]],
] as const) {
  test(`quoted array attribute fields: ${source}`, async () => {
    const { shell } = setup();
    try {
      const result = await shell.exec(source);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), expected);
    } finally { await shell.dispose(); }
  });
}
