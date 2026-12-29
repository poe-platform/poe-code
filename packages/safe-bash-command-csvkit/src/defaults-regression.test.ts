import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, test, vi } from "vitest";
import { gzipSync } from "node:zlib";
import type { CommandContext } from "safe-bash-contracts";
import { createCsvkitCommand, type CsvkitCommandsOptions } from "./command.js";
import { portableLocale } from "./portable-locale.js";

const sniffWarning = "agate/table/from_csv.py:83: RuntimeWarning: Error sniffing CSV dialect: Could not determine delimiter\n  kwargs['dialect'] = csv.Sniffer().sniff(sample)\n";

async function invoke(name: string, input: string | Uint8Array, args: string[], files: Record<string, string | Uint8Array> = {}, options: CsvkitCommandsOptions = {}) {
  let stdout = "", stderr = "";
  const encoder = new TextEncoder();
  const backing = createMemoryFuseFileSystem();
  const decoder = new TextDecoder();
  for (const [path, value] of Object.entries(files)) await writeFuseFile(backing, path, typeof value === "string" ? encoder.encode(value) : value);
  const context = {
    command: name, args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () { yield typeof input === "string" ? encoder.encode(input) : input; })(),
    stdout: { async write(bytes: Uint8Array) { stdout += decoder.decode(bytes, { stream: true }); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    fs: backing
  } as unknown as CommandContext;
  const result = await createCsvkitCommand({ ...options, name }).execute(context);
  for (const entry of await readFuseDirectory(backing, "/")) if (entry.type === "file") files[`/${new TextDecoder().decode(entry.name)}`] = await readFuseFile(backing, `/${new TextDecoder().decode(entry.name)}`);
  return { ...result, stdout, stderr };
}

// Recorded csvkit 2.2.0 / Agate 1.14.2 on CPython 3.12.3.
test.each([
  ["csvjson", "[]"], ["csvlook", "||\n|  |\n"], ["csvsort", "\n"]
])("%s accepts empty and BOM-only input", async (name, stdout) => {
  for (const input of ["", "\ufeff"]) {
    for (const args of [[], ["-y", "0"], ["-H"]]) {
      const expected = { exitCode: 0, stdout, stderr: args.includes("-y") ? "" : sniffWarning };
      expect(await invoke(name, input, args)).toEqual(expected);
      expect(await invoke(name, "", [...args, "/empty.csv"], { "/empty.csv": input })).toEqual(expected);
    }
  }
});

test.each([["csvcut", "\n"], ["csvformat", ""]])("%s preserves direct empty-stream output", async (name, stdout) => {
  for (const input of ["", "\ufeff"]) {
    expect(await invoke(name, input, [])).toEqual({ exitCode: 0, stdout, stderr: "" });
  }
});

test.each([
  ["csvjson", "[]"], ["csvlook", "| a | b |\n| - | - |\n"], ["csvsort", "a,b\n"]
])("%s preserves header-only output", async (name, stdout) => {
  expect(await invoke(name, "a,b\n", [])).toEqual({ exitCode: 0, stdout, stderr: "" });
});

test("csvjson preserves custom null markers before the positional separator", async () => {
  expect(await invoke("csvjson", "", ["--null-value", "ordinary", "--", "/data.csv"], {
    "/data.csv": "name,note\nAlice,ordinary\nBob,kept\n"
  })).toEqual({ exitCode: 0, stdout: '[{"name": "Alice", "note": null}, {"name": "Bob", "note": "kept"}]', stderr: "" });
});

test.each(["csvlook", "csvjson", "csvsort", "csvstat"])("%s accepts a header without data rows", async name => {
  expect((await invoke(name, "name\n", [])).exitCode).toBe(0);
});

// Recorded csvkit 2.2.0 / Agate 1.14.2 on CPython 3.12.3.
test.each([
  ["csvjson", "[{}]", "[]"],
  ["csvlook", "||\n|  |\n||\n", "||\n|  |\n"],
  ["csvsort", "\n\n", "\n"]
])("%s preserves a headerless zero-column record", async (name, stdout, headerOnly) => {
  const files = { "/blank.csv": Uint8Array.of(10) };
  expect(await invoke(name, "", ["-H", "/blank.csv"], files))
    .toEqual({ exitCode: 0, stdout, stderr: sniffWarning });
  expect(await invoke(name, "\n", []))
    .toEqual({ exitCode: 0, stdout: headerOnly, stderr: sniffWarning });
});

test.each(["csvjson", "csvlook", "csvsort"])("%s rejects values beyond zero columns", async name => {
  expect(await invoke(name, "\nx\n", ["-H", "-y0"]))
    .toEqual({ exitCode: 1, stdout: "", stderr: "ValueError: Row 1 has 1 values, but Table only has 0 columns.\n" });
});

test("csvstat counts a headerless zero-column record", async () => {
  expect(await invoke("csvstat", "\n", ["-H", "--count"]))
    .toEqual({ exitCode: 0, stdout: "1\n", stderr: "" });
});

test("portable commands normalize missing and duplicate headers", async () => {
  expect(await invoke("csvsort", "a,a\n2,1\n1,2\n", ["-c", "1"])).toEqual({ exitCode: 0, stdout: "a,a_2\n1,2\n2,1\n", stderr: 'agate/utils.py:288: DuplicateColumnWarning: Column name "a" already exists in Table. Column will be renamed to "a_2".\n  warn_duplicate_column(new_value, final_value)\n' });
  const look = await invoke("csvlook", "a,,c\n1,2,3\n", []);
  expect(look.exitCode).toBe(0);
  expect(look.stdout.split("\n")[0]!.split("|").map(cell => cell.trim())).toEqual(["", "a", "b", "c", ""]);
  expect(await invoke("csvjoin", "", ["-I", "-c", "id", "/a.csv", "/b.csv"], {
    "/a.csv": "id,val,val2\n1,x,z\n", "/b.csv": "id,val\n1,y\n"
  })).toEqual({ exitCode: 0, stdout: "id,val,val2,val2_2\n1,x,z,y\n", stderr: 'agate/utils.py:288: DuplicateColumnWarning: Column name "val2" already exists in Table. Column will be renamed to "val2_2".\n  warn_duplicate_column(new_value, final_value)\n' });
});

test("portable csvgrep reads a match file from the VFS", async () => {
  expect(await invoke("csvgrep", "name\nfoo\nbar\n", ["-c", "1", "-f", "/patterns"], { "/patterns": "foo\n" }))
    .toEqual({ exitCode: 0, stdout: "name\nfoo\n", stderr: "" });
});

test("C locale supports default fixed, integer and arbitrary precision formats", () => {
  expect(portableLocale.formatNumber("1.25", "C", "%f", false)).toBe("1.250000");
  for (const format of ["%d", "%i"]) expect(portableLocale.formatNumber("-2.75", "C", format, false)).toBe("-2");
  expect(portableLocale.formatNumber("1.5", "C", "%.101f", false)).toBe("1.5" + "0".repeat(100));
});

test.each(["csvsort", "csvstat", "csvjoin", "csvjson", "csvlook", "in2csv", "csvgrep", "csvcut"])("%s yields with a frozen clock", async name => {
  vi.spyOn(Date, "now").mockReturnValue(0);
  vi.spyOn(performance, "now").mockReturnValue(0);
  let ticks = 0;
  const timer = setInterval(() => ticks++, 0);
  try {
    const args = name === "csvgrep" ? ["-c", "1", "-m", "x"] : name === "in2csv" ? ["-f", "csv"] : [];
    const result = await invoke(name, "name\n" + "x\n".repeat(2500), args);
    expect(result.exitCode).toBe(0);
    expect(ticks).toBeGreaterThan(0);
  } finally { clearInterval(timer); vi.restoreAllMocks(); }
});


test("csvpy passes normalized headers to its Agate interpreter", async () => {
  let headers: readonly string[] | undefined;
  const result = await invoke("csvpy", "", ["--agate", "-I", "/table.csv"], { "/table.csv": "a,a,\n1,2,3\n" }, {
    interpreter: { modes: ["agate"], async load() { throw new Error("expected converted table"); },
      async loadConverted(input) {
        headers = (await input.table()).headers;
        return { profile: "test", async interact() { return 0; }, async close() {} };
      }
    }
  });
  expect(result.exitCode).toBe(0);
  expect(headers).toEqual(["a", "a_2", "c"]);
});

test("match files and CSV input share the configured byte budget", async () => {
  const result = await invoke("csvgrep", "name\nfoo\n", ["-c", "1", "-f", "/patterns"], { "/patterns": "foo\n" }, { limits: { maxInputBytes: 10 } });
  expect(result.exitCode).toBe(78);
  expect(result.stderr).toContain("input byte budget exceeded");
});


test.each(["csvlook", "csvstat", "csvjson", "csvsort", "csvjoin", "csvsql", "in2csv"])("%s accepts a numeric single-column CSV with portable defaults", async name => {
  const result = await invoke(name, "x\n2\n4\n", name === "in2csv" ? ["-f", "csv"] : []);
  expect(result.exitCode).toBe(0);
  expect(result.stdout.length).toBeGreaterThan(0);
  expect(result.stderr).toBe(sniffWarning);
});


test.each([
  ["latin1", new Uint8Array([120, 10, 233, 10]), "x\né\n"],
  ["cp1252", new Uint8Array([120, 10, 128, 10]), "x\n€\n"],
  ["ascii", new TextEncoder().encode("x\nvalue\n"), "x\nvalue\n"],
  ["utf-16", new Uint8Array([255, 254, 120, 0, 10, 0, 233, 0, 10, 0]), "x\né\n"]
] as const)("portable csvcut includes the %s codec", async (encoding, bytes, expected) => {
  const result = await invoke("csvcut", bytes, ["-e", encoding]);
  expect(result.exitCode).toBe(0);
  // Input codecs normalize selected encodings to UTF-8 stdout.
  expect(result.stderr).toBe("");
  expect(result.stdout).toBe(expected);
});


// csvstat applies rstrip('0').rstrip('.') after the formatter returns its text.
test.each([[[], "1,23\n"], [["-G"], "123\n"]] as const)("csvstat strips terminal zeroes from portable decimal patterns (%s)", async (args, stdout) => {
  expect(await invoke("csvstat", "a\n1230\n", ["--min", "--decimal-format", "#,##0.###", ...args]))
    .toEqual({ exitCode: 0, stdout, stderr: sniffWarning });
});

test("portable csvstat formats decimal scores without host locale bindings", async () => {
  const result = await invoke("csvstat", "id,name,score\n1,Alice,95.5\n2,Bob,82.0\n", []);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toContain("95.5");
  expect(result.stdout).toContain("88.75");
});

// Recorded csvkit 2.2.0 / CPython 3.14.2 results, LC_ALL=C.
test.each([
  ["%,.3f", "None\n"],
  ["%,.2e", "None\n"],
  ["%,d", "None\n"],
  ["%.3f", "1234.5\n"]
])("portable csvstat preserves the per-statistic result for %s", async (format, stdout) => {
  for (const args of [[], ["-G"], ["-y0"], ["-G", "-y0"]]) {
    expect(await invoke("csvstat", "score\n1234.5\n", ["--min", "--decimal-format", format, ...args]))
      .toEqual({ exitCode: 0, stdout, stderr: args.includes("-y0") ? "" : sniffWarning });
  }
});

test("csvstat continues with other columns after a decimal format failure", async () => {
  expect(await invoke("csvstat", "score,date\n1234.5,2026-12-18\n", ["-y0", "--min", "--decimal-format", "%,.3f"]))
    .toEqual({ exitCode: 0, stdout: "  1. score: None\n  2. date: 2026-12-18\n", stderr: "" });
});

test("csvstat bounds the per-statistic failure output", async () => {
  const result = await invoke("csvstat", "score\n1234.5\n", ["-y0", "--min", "--decimal-format", "%,.3f"], {}, {
    limits: { maxOutputBytes: 4 }
  });
  expect(result.exitCode).toBe(78);
  expect(result.stdout).toBe("");
  expect(new TextEncoder().encode(result.stdout + result.stderr).length).toBeLessThanOrEqual(4);
});

test("portable csvsql executes a query with its default SQLite provider", async () => {
  expect(await invoke("csvsql", "", ["--query", "SELECT name, score FROM scores WHERE score > 85", "/scores.csv"], {
    "/scores.csv": "id,name,score\n1,Alice,95.5\n2,Bob,82.0\n"
  })).toEqual({ exitCode: 0, stdout: "name,score\nAlice,95.5\n", stderr: "" });
});

test("portable csvcut decompresses gzip with its default provider", async () => {
  expect(await invoke("csvcut", "", ["-c", "name", "/scores.csv.gz"], { "/scores.csv.gz": gzipSync("name,score\nAlice,95.5\n") }))
    .toEqual({ exitCode: 0, stdout: "name\nAlice\n", stderr: "" });
});

// Recorded compressed CSV bytes; tests never invoke host compression commands.
const compressedCsv = {
  bz2: "QlpoOTFBWSZTWUuwrDEAAAldgAAQAAUCICAAKieYACAAIpo2oGMoUwAE047WZwBPkpJo9Cj4u5IpwoSCXYVhiA==",
  xz: "/Td6WFoAAATm1rRGAgAhARYAAAB0L+WjAQAVbmFtZSxzY29yZQpBbGljZSw5NS41CgAAAPk7AzPlL1FxAAEuFlYJVd8ftvN9AQAAAAAEWVo="
};

test.each(["bz2", "xz"] as const)("portable csvcut decompresses %s by default and preserves its input", async extension => {
  const path = `/scores.csv.${extension}`;
  const bytes = Buffer.from(compressedCsv[extension], "base64");
  const files = { [path]: bytes };
  expect(await invoke("csvcut", "", ["-c", "name", path], files))
    .toEqual({ exitCode: 0, stdout: "name\nAlice\n", stderr: "" });
  expect(Object.keys(files)).toEqual([path]);
  expect(files[path]).toEqual(new Uint8Array(bytes));
  expect(await invoke("csvcut", "", ["-c", "name", path], files, { limits: { maxInflatedBytes: 4 } }))
    .toEqual({ exitCode: 78, stdout: "", stderr: "csvkit: unsupported or unqualified: inflated byte budget exceeded\n" });
});

test("portable gzip errors retain Python exception identities", async () => {
  expect(await invoke("csvcut", "", ["-c", "1", "/bad.gz"], { "/bad.gz": Uint8Array.of(1, 2) }))
    .toEqual({ exitCode: 1, stdout: "", stderr: "BadGzipFile: Not a gzipped file (b'\\x01\\x02')\n" });
  const bytes = gzipSync("name,score\nAlice,95.5\n");
  expect(await invoke("csvcut", "", ["-c", "1", "/bad.gz"], { "/bad.gz": bytes.subarray(0, -1) }))
    .toEqual({ exitCode: 1, stdout: "name\nAlice\n", stderr: "EOFError: Compressed file ended before the end-of-stream marker was reached\n" });
});

test("portable csvsql and sql2csv persist and query SQLite database files in the VFS", async () => {
  const files: Record<string, string | Uint8Array> = {
    "/scores.csv": "id,name,score\n1,Alice,95.5\n2,Bob,82.0\n"
  };
  expect(await invoke("csvsql", "", ["--db", "sqlite:///audit.db", "--tables", "cluster_audit", "--insert", "/scores.csv"], files))
    .toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect(files["/audit.db"]).toBeInstanceOf(Uint8Array);
  expect(await invoke("sql2csv", "", ["--db", "sqlite:///audit.db", "--query", "SELECT name, score FROM cluster_audit WHERE score > 85"], files))
    .toEqual({ exitCode: 0, stdout: "name,score\nAlice,95.5\n", stderr: "" });
});
