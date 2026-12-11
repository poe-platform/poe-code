import { describe, expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { CommandRegistry, createCommandArguments, toByteSource } from "safe-bash-contracts";
import { shellValueFromBytes, type ShellValue } from "safe-bash-contracts/value";
import { parseXml } from "@poe-code/xml-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { evalSyncSsconvert, ssconvertCommands, type SsconvertCommandsOptions } from "./command.js";
import { ssconvertCommands as selectedCommands } from "./commands.js";
import { csvFormat } from "./formats/csv.js";
import { xlsxFormat } from "./formats/xlsx.js";

async function fixture(options?: SsconvertCommandsOptions, selected = false) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.csv", new TextEncoder().encode("Name,Amount\nold,1\n"));
  const commands = new CommandRegistry();
  const plugin = selected ? selectedCommands({ formats: [csvFormat, xlsxFormat], ...options }) : ssconvertCommands(options);
  plugin.setup({ commands, use() {}, registerFileSystem() {} });
  const command = commands.get("ssconvert")!;
  return {
    fs, command,
    async run(args: readonly ShellValue[], env: Record<string, string> = {}) {
      let stderr = "";
      const argumentValues = createCommandArguments(args);
      const result = await command.execute({
        command: "ssconvert", cwd: "/", fs, env, args: argumentValues.args, argumentValues,
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      return { ...result, stderr };
    }
  };
}

const unicodeArgs = ["--set", "A1=Growth 2020–2024", "--set=A2=Zoë 東京", "/in.csv", "/out.xlsx"];

for (const selected of [false, true]) {
  describe(selected ? "selected-format plugin" : "default plugin", () => {
    it.each([
      { LC_ALL: "C.UTF-8" },
      { LANG: "C.UTF-8" },
      { LC_CTYPE: "C.utf8", LANG: "C" },
      { LC_ALL: "en_US.utf8", LC_CTYPE: "C", LANG: "C" },
      { LC_ALL: "", LC_CTYPE: "", LANG: "en_US.UTF-8" },
      { LC_NUMERIC: "C", LC_CTYPE: "C.UTF-8" }
    ])("uses the injected character locale for Unicode --set values: %j", async env => {
      const f = await fixture(undefined, selected);
      expect(await f.run(unicodeArgs, env)).toMatchObject({ exitCode: 0, stderr: "" });
      const entries = readZipArchiveEntries(await readFuseFile(f.fs, "/out.xlsx"));
      const sheet = parseXml(new TextDecoder().decode(entries.get("xl/worksheets/sheet1.xml")));
      const cells = sheet.children.find(child => child.localName === "sheetData")!.children.flatMap(row => row.children);
      const values = Object.fromEntries(cells.map(cell => [cell.attributes.find(attribute => attribute.name === "r")!.value,
        cell.children.find(child => child.localName === "is")?.children[0]?.text ??
        cell.children.find(child => child.localName === "v")?.text]));
      expect(values).toMatchObject({ A1: "Growth 2020–2024", A2: "Zoë 東京", B2: "1" });
    });

    it.each([{ LC_ALL: "C.UTF-8" }, { LANG: "C.UTF-8" }])("selects a Unicode sheet name: %j", async env => {
      const f = await fixture(undefined, selected);
      await writeFuseFile(f.fs, "/東京.csv", new TextEncoder().encode("Name,Amount\nZoë,1\n"));
      expect(await f.run(["/東京.csv", "/book.xlsx"], env)).toMatchObject({ exitCode: 0, stderr: "" });
      expect(await f.run(["-T", "Gnumeric_stf:stf_csv", "-O", "sheet=東京.csv", "/book.xlsx", "/selected.csv"], env))
        .toMatchObject({ exitCode: 0, stderr: "" });
      expect(new TextDecoder().decode(await readFuseFile(f.fs, "/selected.csv"))).toBe("Name,Amount\nZoë,1\n");
    });
  });
}

it.each([
  {}, { LC_ALL: "C", LANG: "C.UTF-8" }, { LC_CTYPE: "POSIX", LANG: "C.UTF-8" },
  { LANG: "en_US" }, { LC_ALL: "", LC_CTYPE: "", LANG: "" }, { LC_NUMERIC: "C.UTF-8" }
])("preserves ASCII character locales and accepts ASCII values with spaces: %j", async env => {
  const f = await fixture();
  expect(await f.run(unicodeArgs, env)).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("Invalid byte sequence in conversion input") });
  expect(await readFuseDirectory(f.fs, "/")).toMatchObject([{ name: new TextEncoder().encode("in.csv"), type: "file" }]);
  expect(await f.run(["--set", "A1=Growth 2020-2024", "--set=A2=Zoe Tokyo", "/in.csv", "/ascii.csv"], env))
    .toMatchObject({ exitCode: 0, stderr: "" });
  expect(new TextDecoder().decode(await readFuseFile(f.fs, "/ascii.csv"))).toBe('"Growth 2020-2024",Amount\n"Zoe Tokyo",1\n');
});

it("honors explicit profiles and the configured locale fallback", async () => {
  const ascii = await fixture({ profile: { argumentEncoding: "ascii" } });
  expect(await ascii.run(unicodeArgs, { LC_ALL: "C.UTF-8" })).toMatchObject({ exitCode: 1 });
  const utf8 = await fixture({ profile: { argumentEncoding: "utf8" } });
  expect(await utf8.run(unicodeArgs, { LC_ALL: "C" })).toMatchObject({ exitCode: 0, stderr: "" });
  const configured = await fixture({ environment: { locale: "C.UTF-8" }, profile: { listingEncoding: "ascii" } });
  expect(await configured.run(unicodeArgs)).toMatchObject({ exitCode: 0, stderr: "" });
  expect(await configured.run(unicodeArgs, { LANG: "C" })).toMatchObject({ exitCode: 1 });
});

it.each([
  { bytes: [65, 49, 61, 0xc0, 0x80], message: "Invalid byte sequence in conversion input" },
  { bytes: [65, 49, 61, 0xff], message: "Invalid byte sequence in conversion input" },
  { bytes: [65, 49, 61, 0], message: "Arguments must not contain NUL" }
])("rejects malformed option bytes under UTF-8: $bytes", async ({ bytes, message }) => {
  const f = await fixture();
  expect(await f.run(["--set", shellValueFromBytes(new Uint8Array(bytes)), "/in.csv", "/out.xlsx"], { LANG: "C.UTF-8" }))
    .toMatchObject({ exitCode: 1, stderr: expect.stringContaining(message) });
  expect(await readFuseDirectory(f.fs, "/")).toMatchObject([{ name: new TextEncoder().encode("in.csv"), type: "file" }]);
});

it("defers Unicode updates and sheet options from the synchronous shortcut to the locale-aware command", async () => {
  const f = await fixture();
  for (const args of [unicodeArgs, ["-O", "sheet=東京.csv", "/in.xlsx", "/out.csv"]]) {
    let touched = false;
    expect(evalSyncSsconvert(f.command.execute, args, undefined,
      () => { touched = true; return undefined; }, () => { touched = true; return true; })).toBeUndefined();
    expect(touched).toBe(false);
  }
  expect(await f.run(unicodeArgs, { LC_ALL: "C.UTF-8" })).toMatchObject({ exitCode: 0, stderr: "" });
  expect(await f.run(unicodeArgs, { LC_ALL: "C" })).toMatchObject({ exitCode: 1 });
});

it.each([{ LC_ALL: "C.UTF-8" }, { LANG: "C.UTF-8" }])("keeps ASCII option values valid under UTF-8: %j", async env => {
  const f = await fixture();
  expect(await f.run(["--set", "A1=Growth 2020-2024", "/in.csv", "/ascii.csv"], env))
    .toMatchObject({ exitCode: 0, stderr: "" });
  expect(new TextDecoder().decode(await readFuseFile(f.fs, "/ascii.csv"))).toBe('"Growth 2020-2024",Amount\nold,1\n');
});

it("reports unsupported injected character locales without publishing output", async () => {
  const f = await fixture();
  expect(await f.run(unicodeArgs, { LC_CTYPE: "uncaptured.UTF-8" })).toMatchObject({
    exitCode: 1, stderr: expect.stringContaining("uncaptured runtime locale uncaptured.UTF-8")
  });
  expect(await readFuseDirectory(f.fs, "/")).toMatchObject([{ name: new TextEncoder().encode("in.csv"), type: "file" }]);
});
