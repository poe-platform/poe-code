import { createSsconvertCommand as createSelectedCommand, createSsconvertCommands as createSelectedCommands,
  ssconvertCommands as selectedCommands, type SsconvertCommandsOptions as SelectedCommandOptions } from "safe-bash-command-ssconvert/commands";
import { csvFormat } from "safe-bash-command-ssconvert/formats/csv";
const selectedOptions: SelectedCommandOptions = { formats: [csvFormat], limits: { inputBytes: 1000000 } };
createSelectedCommand(selectedOptions);
createSelectedCommands(selectedOptions);
selectedCommands(selectedOptions);
import { posixPath, createMemoryFuseFileSystem, mkdirFusePath, symlinkFusePath } from "@poe-code/safe-fs/core";
const publicPath: string = posixPath.join("/work", "book.xlsx");
void publicPath;
import { createEngine, readXlsx, createXlsxWriter, referenceText, exportOptionPairs, resolveVfsCwd, createPythonSampleFunctions, recalculateWorkbook,
  type Workbook, type CapabilityContext, type ConversionRequest, type EngineConfig, type EngineOptions, type WorkingDirectoryFileSystem, type PythonUnicodeVersion, type FormulaCapability } from "safe-bash-command-ssconvert";
import { readXlsx as rootReadXlsx, createPythonSampleFunctions as rootPythonFunctions, createSsconvertCommand, createSsconvertCommands, ssconvertCommands, type SsconvertCommandsOptions, type SsconvertLimits, type LabelRange } from "safe-bash-command-ssconvert";
const commandLimits: Partial<SsconvertLimits> = { inputBytes: 1000000, outputBytes: 1000000 };
const commandOptions: SsconvertCommandsOptions = { limits: commandLimits };
const partialOptions: EngineOptions = { environment: { env: {} }, limits: { inputBytes: 1000 } };
await createEngine().dispose();
await createEngine(partialOptions).dispose();
createSsconvertCommand({ environment: { cwd: "/", env: {} } });
if (createSsconvertCommand(commandOptions).name !== "ssconvert" || createSsconvertCommands().length !== 1 || ssconvertCommands().name !== "ssconvert-commands")
  throw new Error("Public command factory consumer failed");
const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 10, sheets: 2, operations: 30 } };
const cwdFilesystem: WorkingDirectoryFileSystem = createMemoryFuseFileSystem();
await mkdirFusePath(cwdFilesystem, "/actual");
await symlinkFusePath(cwdFilesystem, "/actual", "/alias");
if (await resolveVfsCwd("/actual", "/alias", cwdFilesystem, context.signal) !== "/alias")
  throw new Error("Public logical cwd consumer failed");
await cwdFilesystem.destroy();
const original: Workbook = { sheets: [{ id: "s", name: "Consumer", cells: [
  { row: 0, column: 0, value: { kind: "string", value: "Public consumer" } }
] }] };
const formulas: FormulaCapability = { async recalculate(book, context, options) { return recalculateWorkbook(book, context, options); } };
await formulas.recalculate(original, context, { force: false, ignoreCalculationMode: true, queueVolatile: true });
const bytes = await createXlsxWriter("2008")(original, [], context);
const book: Workbook = await readXlsx(bytes, context);
if (book.sheets[0]?.cells[0]?.value.kind !== "string" || rootReadXlsx !== readXlsx)
  throw new Error("Public codec consumer failed");
if (!referenceText.help || [...exportOptionPairs("sheet=Consumer")].length !== 1)
  throw new Error("Public metadata consumer failed");
const config: EngineConfig = { codecs: [], limits: context.limits, environment: context.environment,
  password: { async read(request) {
    if (request.format === "biff") {
      const algorithm: "xor" | "rc4" | "rc4-cryptoapi" = request.algorithm;
      const encoding: "bytes" | "utf16le" = request.encoding;
      const revision: number = request.revision;
      if (!algorithm || !encoding || revision < 1) throw new Error("Invalid public BIFF password request");
    } else if (request.format === "paradox") {
      const algorithm: "paradox" = request.algorithm;
      const encoding: "bytes" = request.encoding;
      const revision: 12 = request.revision;
      const purpose: "encrypt" = request.purpose;
      const maximum: number = request.maxBytes;
      if (!algorithm || !encoding || revision !== 12 || purpose !== "encrypt" || maximum !== 256)
        throw new Error("Invalid public Paradox password request");
    } else {
      const algorithm: "aes-cbc" | "aes-gcm" | "blowfish-cfb8" | "blowfish-cfb64" | "mixed" = request.algorithm;
      const encoding: "utf8" = request.encoding;
      const revision: "1.2" | "libreoffice" = request.revision;
      if (!algorithm || !encoding || !["1.2", "libreoffice"].includes(revision)) throw new Error("Invalid public ODF password request");
    }
    if (request.maxBytes < 1 || request.signal.aborted) throw new Error("Invalid public password bounds");
    return undefined;
  } } };
const request: ConversionRequest = { input: { kind: "stream", source: [bytes] },
  destination: { kind: "stream", sink: { async write() {} } },
  importType: "Gnumeric_Excel:xlsx", exportType: "Gnumeric_Excel:xlsx2" };
const engine = createEngine(config);
try {
  if ((await engine.convert(request, context)).exitCode !== 0) throw new Error("Public engine consumer failed");
  const labels: LabelRange = { axis: "row", labels: { startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 },
    data: { startRow: 0, endRow: 0, startColumn: 1, endColumn: 255 } };
  const labelled: Workbook = { ...original, automaticLabelLookup: true,
    sheets: [{ ...original.sheets[0]!, labelRanges: [labels] }] };
  const owned = await engine.readWorkbook({ kind: "stream", source: [await createXlsxWriter("2008")(labelled, [], context)] },
    { importType: "Gnumeric_Excel:xlsx" }, context);
  await engine.writeWorkbook(owned, { kind: "stream", sink: { async write() {} } },
    { exportType: "Gnumeric_Excel:excel_biff8" }, context);
}
finally { await engine.dispose(); }

// Non-scalar cooperative port results remain typed at the public boundary.
const nonScalarPorts: NonNullable<EngineConfig["runtimeFunctions"]> = {
  HOST_ARRAY: { signature: "", implementation() {
    return { kind: "matrix", rows: [[{ kind: "number", value: 2 }, { kind: "blank" }]] };
  } },
  HOST_REFERENCE: { signature: "r", implementation(args) {
    const result = args[0];
    return result?.kind === "range" ? result : { kind: "error", value: "#REF!" };
  } }
};
const arrayResult: import("safe-bash-command-ssconvert").RuntimeFunctionResult = { kind: "matrix", rows: [[{ kind: "number", value: 2 }]] };
if (!nonScalarPorts.HOST_ARRAY || arrayResult.kind !== "matrix") throw new Error("Invalid public non-scalar consumer");

const databaseQuery: import("safe-bash-command-ssconvert").DatabaseQuery = (request, host) => {
  const readOnly: true = request.readOnly;
  const sql: string = request.sql;
  if (!readOnly || !sql || host.context.signal.aborted) return { kind: "empty" };
  host.tick();
  return { kind: "recordset", rows: [[{ kind: "number", value: 45292, format: "yyyy-mm-dd" }, { kind: "blank" }]] };
};
const { createDatabaseFunctions } = await import("safe-bash-command-ssconvert");
const databaseConfig: EngineConfig = { ...config, runtimeFunctions: createDatabaseFunctions(databaseQuery) };
void databaseConfig;

const unicodeVersion: PythonUnicodeVersion = "15.1.0";
const pythonConfig: EngineConfig = { ...config, runtimeFunctions: createPythonSampleFunctions({ unicodeVersion }) };
if (rootPythonFunctions !== createPythonSampleFunctions || !pythonConfig.runtimeFunctions?.PY_CAPWORDS)
  throw new Error("Invalid public Python Unicode profile consumer");

// Exercise the distributed SDK (both subpaths), including source timezone names.
const { createEngine: rootCreateEngine } = await import("safe-bash-command-ssconvert");
if (rootCreateEngine !== createEngine) throw new Error("Public ssconvert subpaths diverged");
for (const [timezone, winter, summer] of [
  ["UTC", "2026-01-20 12:34UTC", "2026-09-20 12:34UTC"],
  ["America/Los_Angeles", "2026-01-20 04:34PST", "2026-09-20 05:34PDT"],
  ["Asia/Kolkata", "2026-01-20 18:04IST", "2026-09-20 18:04IST"],
  ["Europe/Warsaw", "2026-01-20 13:34CET", "2026-09-20 14:34CEST"]
] as const) {
  for (const [time, expected] of [[1768912440000, winter], [1789907640000, summer]] as const) {
    const glossary: Workbook = { sheets: [{ id: "g", name: "Glossary", cells: [
      { row: 0, column: 0, value: { kind: "string", value: "Term" } },
      { row: 1, column: 0, value: { kind: "string", value: "word" } }
    ] }] };
    const chunks: Uint8Array[] = [];
    const glossaryEngine = rootCreateEngine({ codecs: [], environment: { ...context.environment, timezone },
      limits: context.limits, clock: { now: () => time } });
    try {
      const ownedGlossary = await glossaryEngine.readWorkbook({ kind: "stream", source: [await createXlsxWriter("2008")(glossary, [], context)] },
        { importType: "Gnumeric_Excel:xlsx" }, context);
      await glossaryEngine.writeWorkbook(ownedGlossary, { kind: "stream", sink: { async write(bytes) { chunks.push(bytes); } } },
        { exportType: "Gnumeric_GnomeGlossary:po" }, context);
      const text = new TextDecoder().decode(new Uint8Array(chunks.flatMap(chunk => [...chunk])));
      if (!text.includes(`"POT-Creation-Date: ${expected}\\n"`))
        throw new Error(`Public glossary timestamp failed: ${timezone} ${time}`);
    } finally { await glossaryEngine.dispose(); }
  }
}
