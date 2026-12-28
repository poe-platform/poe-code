import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createAwkCommand } from "./index.js";

async function run(args: string[], input = "") {
  const argumentValues = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createAwkCommand().execute({
    command: "awk", args: argumentValues.args, argumentValues,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { ...result, stdout, stderr };
}

for (const [assignment, selector] of [
  ["", "FS"],
  ['FS=","', "FS"],
  ['FPAT="[a-z]+"', "FPAT"],
  ['FIELDWIDTHS="2 3"', "FIELDWIDTHS"],
  ['FIELDWIDTHS=""', "FIELDWIDTHS"],
  ['FPAT=""', "FPAT"],
  ['FIELDWIDTHS="2 3"; FS=FS', "FS"],
  ['FIELDWIDTHS="2 3"; FPAT=FPAT', "FPAT"],
  ['FIELDWIDTHS="2 3"; FPAT=FPAT; FIELDWIDTHS=FIELDWIDTHS', "FIELDWIDTHS"],
  ['FPAT="x"; FS=FS; FPAT++', "FPAT"],
  ['FIELDWIDTHS=1; FS=FS; FIELDWIDTHS+=1', "FIELDWIDTHS"],
  ['FS=0; FPAT=FPAT; FS++', "FS"],
] as const) {
  test(`PROCINFO field selector: ${assignment || "default"}`, async () => {
    assert.deepEqual(await run([`BEGIN { ${assignment}; print PROCINFO["FS"] }`]),
      { exitCode: 0, stdout: selector + "\n", stderr: "" });
  });
}

for (const [assignment, selector] of [
  ['FS=","', "FS"], ['FPAT=FPAT', "FPAT"], ['FIELDWIDTHS="2 3"', "FIELDWIDTHS"],
] as const) {
  test(`assigning ${selector} replaces a user-written selector and preserves other PROCINFO entries`, async () => {
    assert.deepEqual(await run([`BEGIN {
      PROCINFO["FS"]="manual"; PROCINFO["custom"]="kept"; PROCINFO["sorted_in"]="@ind_str_desc";
      print PROCINFO["FS"]; ${assignment}; print PROCINFO["FS"],PROCINFO["custom"];
      a["a"]=1; a["b"]=2; for (i in a) print i
    }`]), { exitCode: 0, stdout: `manual\n${selector} kept\nb\na\n`, stderr: "" });
  });
}

for (const [assignment, reassignment] of [
  ['FS=","', 'FS=FS'], ['FPAT="[a-z]+"', 'FPAT=FPAT'], ['FIELDWIDTHS="2 3"', 'FIELDWIDTHS=FIELDWIDTHS'],
] as const) {
  test(`reassigning the active ${reassignment} preserves user metadata when its value is unchanged`, async () => {
    assert.deepEqual(await run([`BEGIN {
      ${assignment}; PROCINFO["FS"]="manual"; ${reassignment}; print PROCINFO["FS"];
      delete PROCINFO["FS"]; ${reassignment}; print ("FS" in PROCINFO)
    }`]), { exitCode: 0, stdout: "manual\n0\n", stderr: "" });
  });
}

for (const assignment of ['FS=":"', 'FPAT="[a-z]+"', 'FIELDWIDTHS="2 3"']) {
  test(`reads, split and patsplit preserve the selector after ${assignment}`, async () => {
    assert.deepEqual(await run([`BEGIN {
      ${assignment}; before=PROCINFO["FS"]; ignored=FS;
      split("a:b",a); split("a:b",a,":"); patsplit("ab12cd",b,"[a-z]+"); patsplit("abc",b);
      print PROCINFO["FS"]==before;
      PROCINFO["FS"]="manual"; ignored=FS; split("a:b",a); patsplit("abc",b);
      $0="abc"; print PROCINFO["FS"]
    } { print PROCINFO["FS"] }`], "abc\n"),
    { exitCode: 0, stdout: "1\nmanual\nmanual\n", stderr: "" });
  });
}

for (const [initial, assignment, before, after] of [
  ['FS=" "', 'FPAT="[a-z]+"', "1 ab-cde", "2 ab"],
  ['FPAT="[a-z]+"', 'FIELDWIDTHS="1 2"', "2 ab", "2 a"],
  ['FIELDWIDTHS="1 2"', 'FS=FS', "2 a", "1 ab-cde"],
] as const) {
  const selector = assignment.split("=")[0]!;
  test(`switching to ${selector} preserves current fields until record reassignment`, async () => {
    assert.deepEqual(await run([`BEGIN { ${initial} }
      { ${assignment}; print PROCINFO["FS"],NF,$1; $0=$0; print PROCINFO["FS"],NF,$1 }`], "ab-cde\nab-cde\n"),
    { exitCode: 0, stdout: `${selector} ${before}\n${selector} ${after}\n${selector} ${after}\n${selector} ${after}\n`, stderr: "" });
  });
}

test("getline observes the selected mode before reading a record", async () => {
  assert.deepEqual(await run(['BEGIN { print PROCINFO["FS"]; FPAT="[a-z]+"; getline; print PROCINFO["FS"],NF,$2 }'], "ab-cde\n"),
    { exitCode: 0, stdout: "FS\nFPAT 2 cde\n", stderr: "" });
});

for (const [assignment, selector] of [["FS=,", "FS"], ["FPAT=[a-z]+", "FPAT"], ["FIELDWIDTHS=2 3", "FIELDWIDTHS"]] as const) {
  test(`command-line assignments update the selector: ${selector}`, async () => {
    for (const args of [["-v", assignment, 'BEGIN { print PROCINFO["FS"] }'], ['{ print PROCINFO["FS"] }', assignment]]) {
      assert.deepEqual(await run(args, "abc\n"), { exitCode: 0, stdout: selector + "\n", stderr: "" });
    }
  });
}

test("deleting selector metadata preserves the deletion until a mode assignment", async () => {
  assert.deepEqual(await run(['BEGIN { delete PROCINFO["FS"]; print ("FS" in PROCINFO); FS=","; print PROCINFO["FS"]; delete PROCINFO; print ("FS" in PROCINFO); FPAT=FPAT; print PROCINFO["FS"] }']),
    { exitCode: 0, stdout: "0\nFS\n0\nFPAT\n", stderr: "" });
});

for (const mode of ["--posix", "--traditional"]) {
  for (const statement of ["", 'FS=FS', 'FPAT="[a-z]+"', 'FIELDWIDTHS="2 3"', 'ignored=FS', 'split("a b",a)', '$0="a b"']) {
    test(`${mode} keeps PROCINFO ordinary after ${statement || "initialization"}`, async () => {
      assert.deepEqual(await run([mode, `BEGIN {
        print ("FS" in PROCINFO); ${statement}; print ("FS" in PROCINFO);
        PROCINFO["FS"]="manual"; ${statement}; print PROCINFO["FS"]
      }`]), { exitCode: 0, stdout: "0\n0\nmanual\n", stderr: "" });
    });
  }
}
