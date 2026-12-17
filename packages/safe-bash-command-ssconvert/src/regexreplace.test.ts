import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { csvFormat } from "./formats/csv.js";

it("evaluates ASCII and Unicode regex formulas through CSV conversion", async () => {
  const formulas = ['=REGEXREPLACE("abc123","[0-9]+","X")',
    '=REGEXREPLACE("a1b2","[0-9]","X")', '=REGEXREPLACE("abc","z","X")',
    '=REGEXMATCH("abc123","[0-9]+")',
    '=REGEXREPLACE("café😀","(é)(😀)","$2$1")',
    '=XMATCH("^.$",{"😀","東京"},3)',
    '=XLOOKUP("東京",{"Paris";"東京"},{10;20},,3)'];
  const csv = formulas.map(formula => 'x,"' + formula.replaceAll('"', '""') + '"').join("\n") + "\n";
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.csv", new TextEncoder().encode(csv));
  const diagnostics: Uint8Array[] = [];
  const output: Uint8Array[] = [];
  const result = await createSsconvertCommand({ formats: [csvFormat] }).execute({
    command: "ssconvert", cwd: "/", env: {}, fs: fs,
    ...createCommandArguments(["-I", "Gnumeric_stf:stf_csvtab", "-T", "Gnumeric_stf:stf_csv", "/input.csv", "/output.csv"]),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes: Uint8Array) { output.push(bytes); } }, stderr: { async write(bytes: Uint8Array) { diagnostics.push(bytes); } }
  });
  expect(result.exitCode, diagnostics.map(bytes => new TextDecoder().decode(bytes)).join("")).toBe(0);
  expect(diagnostics).toEqual([]);
  expect(output).toEqual([]);
  expect(new TextDecoder().decode(await readFuseFile(fs, "/input.csv"))).toBe(csv);
  expect(new TextDecoder().decode(await readFuseFile(fs, "/output.csv"))).toBe("x,abcX\nx,aXbX\nx,abc\nx,#NAME?\nx,caf😀é\nx,1\nx,20\n");
});
