import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createSyntheticMp4 } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, type FuseFileSystem, type FuseInode } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext, type CommandDefinition } from "safe-bash-contracts";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { createSpongeCommand } from "safe-bash-command-sponge";
import { createSqlite3Command } from "../../../safe-bash-command-sqlite3/src/index.js";
import { createQpdfCommand } from "../../src/commands/qpdf/index.js";
import { createSofficeCommand } from "safe-bash-command-soffice";
import { createMmdcCommand } from "safe-bash-command-mmdc";
import { createPdfimagesCommand } from "../../src/commands/pdfimages/index.js";
import { createPdfuniteCommand, createPdfseparateCommand } from "../../src/commands/pdfinfo/index.js";
import { createPdftkCommand } from "safe-bash-command-pdftk";
import { createPdftoppmCommand, createPdftocairoCommand } from "../../src/commands/pdftoppm/index.js";
import { createPdftotextCommand, createPdftohtmlCommand } from "../../src/commands/pdftotext/index.js";
import { createSipsCommand } from "safe-bash-command-sips";
import { createConvertCommand } from "../../src/commands/imagemagick/index.js";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { createHostnameCommand } from "safe-bash-command-hostname";
import { mikeYqCommands } from "safe-bash-command-yq/mike";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";
import workbook from "../fixtures/csvkit/in2csv-workbook-package-reference.json" with { type: "json" };

const encoder = new TextEncoder();
const document = PdfDocument.create();
const page = document.addPage([20, 20]);
page.drawText("Hi", { x: 1, y: 1, size: 6 });
page.drawImage(document.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])), { x: 10, y: 10, width: 2, height: 2 });
const fixtures: Record<string, Uint8Array> = {
  "/in.pdf": document.save(),
  "/in.png": encodePng({ width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) }),
  "/in.mp4": createSyntheticMp4({ width: 2, height: 2, fps: 1, frameCount: 2 }),
  "/in.csv": encoder.encode("name,count\nexample,1\n"),
  "/in.mmd": encoder.encode("flowchart TD; A --> B"),
  "/out": encoder.encode("old"),
};

function createSqliteWithoutSerializer(): CommandDefinition {
  const database = new DatabaseSync(":memory:");
  const command = createSqlite3Command({ engine: { exec(sql: string) {
    const statement = database.prepare(sql);
    const columns = statement.columns().map(column => column.name);
    if (columns.length === 0) { statement.run(); return []; }
    const rows = statement.all().map(row => columns.map(column => row[column]!));
    return [{ columns, rows }];
  } } });
  return { ...command, async execute(context) {
    try { return await command.execute(context); }
    finally { database.close(); }
  } };
}

const cases: [string, () => CommandDefinition, string[], string?][] = [
  ["sponge overwrite", createSpongeCommand, ["/out"], "é🌊"],
  ["sponge append", createSpongeCommand, ["-a", "/out"], "é🌊"],
  ["sqlite persistence", createSqlite3Command, ["/db", "CREATE TABLE t (a); INSERT INTO t VALUES (1);"]],
  ["sqlite once", createSqlite3Command, [":memory:"], ".once /out\nSELECT 123;\n"],
  ["sqlite output", createSqlite3Command, [":memory:"], ".output /out\nSELECT 123;\nSELECT 456;\n"],
  ["sqlite save", createSqlite3Command, [":memory:"], "CREATE TABLE t (a);\n.save /db\n"],
  ["sqlite backup", createSqlite3Command, [":memory:"], "CREATE TABLE t (a);\n.backup /db\n"],
  ["sqlite injected persistence", createSqliteWithoutSerializer, ["/db", "CREATE TABLE t (a); INSERT INTO t VALUES (1);"]],
  ["sqlite injected save", createSqliteWithoutSerializer, [":memory:"], "CREATE TABLE t (a);\n.save /db\n"],
  ["sqlite injected backup", createSqliteWithoutSerializer, [":memory:"], "CREATE TABLE t (a);\n.backup /db\n"],
  ["qpdf", createQpdfCommand, ["/in.pdf", "/out.pdf"]],
  ["soffice", createSofficeCommand, ["--convert-to", "txt", "/in.csv"]],
  ["mmdc atomic publication", createMmdcCommand, ["-i", "/in.mmd", "-o", "/out.svg"]],
  ["mmdc non-enumerable budget owner", createMmdcCommand, ["-i", "/in.mmd", "-o", "/out.svg"]],
  ["pdfimages", createPdfimagesCommand, ["-png", "/in.pdf", "/image"]],
  ["pdfunite", createPdfuniteCommand, ["/in.pdf", "/in.pdf", "/out.pdf"]],
  ["pdfseparate", createPdfseparateCommand, ["/in.pdf", "/page-%d.pdf"]],
  ["pdftk", createPdftkCommand, ["/in.pdf", "cat", "output", "/out.pdf"]],
  ["pdftoppm", createPdftoppmCommand, ["-r", "12", "/in.pdf", "/page"]],
  ["pdftocairo", createPdftocairoCommand, ["-png", "-r", "12", "/in.pdf", "/page"]],
  ["pdftotext", createPdftotextCommand, ["/in.pdf", "/out.txt"]],
  ["pdftohtml", createPdftohtmlCommand, ["/in.pdf", "/out.html"]],
  ["sips", createSipsCommand, ["-s", "format", "bmp", "/in.png", "--out", "/out.bmp"]],
  ["imagemagick", createConvertCommand, ["/in.png", "/out.bmp"]],
  ["ffmpeg file", createFfmpegCommand, ["-i", "/in.mp4", "-c", "copy", "/out.mp4"]],
  ["ffmpeg segments", createFfmpegCommand, ["-i", "/in.mp4", "-c", "copy", "-hls_time", "1", "/index.m3u8"]],
  ["ffmpeg images", createFfmpegCommand, ["-i", "/in.png", "/frame-%d.png"]],
  ["hostname", () => createHostnameCommand({ allowSet: true }), ["example"]],
];

for (const [name, create, args, input = ""] of cases) {
  test(`${name} charges file output once and rejects writes beyond the shared budget`, async () => {
    async function run(limit: number) {
      const fs = createMemoryFuseFileSystem();
      // PDF commands use caller-provided scratch storage, separate from output.
      await mkdirFusePath(fs, "/tmp");
      for (const [path, bytes] of Object.entries(fixtures)) await writeFuseFile(fs, path, bytes);
      let written = 0, charged = 0, attempts = 0;
      const native = fs;
      const scratch = new Set<FuseInode>();
      const observed: FuseFileSystem = {
        ...native,
        async lookup(parent, entry, options) {
          const result = await native.lookup(parent, entry, options);
          if (scratch.has(parent) || (parent === native.root && new TextDecoder().decode(entry) === "tmp")) scratch.add(result.ino);
          return result;
        },
        async create(parent, entry, options) {
          const result = await native.create!(parent, entry, options);
          if (scratch.has(parent)) scratch.add(result.ino);
          return result;
        },
        async createAnonymous(parent, mode, options) {
          const result = await native.createAnonymous!(parent, mode, options);
          scratch.add(result.ino);
          return result;
        },
        async write(ino, fh, offset, bytes, options) {
          const count = await native.write!(ino, fh, offset, bytes, options);
          if (!scratch.has(ino)) written += count;
          return count;
        },
        async append(ino, fh, bytes, options) {
          const result = await native.append!(ino, fh, bytes, options);
          if (!scratch.has(ino)) written += result.count;
          return result;
        },
        async publish(parent, entry, source, options) {
          let consumed = 0;
          const result = await native.publish!(parent, entry, (async function* () {
            for await (const bytes of source) { consumed += bytes.length; yield bytes; }
          })(), options);
          // Atomic append republishes the original bytes without charging them again.
          if (!scratch.has(parent)) written += consumed - (name === "sponge append" ? fixtures["/out"]!.length : 0);
          return result;
        },
      };
      const errors: string[] = [];
      const carrier = createCommandArguments(args);
      const context: CommandContext = {
        command: create().name, args: carrier.args, argumentValues: carrier, cwd: "/", env: {}, fs: observed,
        signal: new AbortController().signal, registerCleanup() {},
        stdin: (async function* () { yield encoder.encode(input); })(),
        stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      };
      if (name === "mmdc non-enumerable budget owner") Object.defineProperty(context, "registerCleanup", { enumerable: false });
      bindFileOutputBudget(context, sink => ({ async write(bytes) {
        attempts++;
        if (bytes.length > limit - charged) throw new Error("bound file-output budget exceeded");
        charged += bytes.length;
        await sink.write(bytes);
      } }), async (bytes, write) => {
        attempts++;
        if (bytes.length > limit - charged) throw new Error("bound file-output budget exceeded");
        const count = await write(); charged += count; return count;
      });
      let exitCode: number | undefined;
      try { exitCode = (await create().execute(context)).exitCode; }
      catch (error) { errors.push(String(error)); }
      return { charged, written, attempts, exitCode, errors: errors.join(""), fs };
    }
    const success = await run(Infinity);
    assert.equal(success.exitCode, 0, success.errors);
    assert.ok(success.charged > 0, "file output must reach the bound budget");
    assert.equal(success.charged, success.written, "each output byte is charged once");
    if (name === "sponge append" || name === "sponge overwrite") {
      assert.equal(new TextDecoder().decode(await readFuseFile(success.fs, "/out")), name === "sponge append" ? "oldé🌊" : "é🌊");
      assert.equal(success.charged, 6, "existing file content must not consume the append budget");
    }
    if (name === "sqlite output") {
      assert.equal(new TextDecoder().decode(await readFuseFile(success.fs, "/out")), "123\n456\n");
      assert.equal(success.charged, 8, "each statement must consume only its new output bytes");
    }
    if (name.startsWith("sqlite injected")) {
      const shell = new Shell({ fs: success.fs }).register(createSqlite3Command());
      try {
        const schema = await shell.exec('sqlite3 /db "SELECT name FROM sqlite_schema WHERE name = \'t\';"');
        assert.equal(schema.exitCode, 0, schema.stderr);
        assert.equal(schema.stdout, "t\n", "fallback persistence must retain the schema");
        if (name === "sqlite injected persistence") {
          const query = await shell.exec('sqlite3 /db "SELECT a FROM t;"');
          assert.equal(query.exitCode, 0, query.stderr);
          assert.equal(query.stdout, "1\n");
        }
      } finally { await shell.dispose(); }
    }
    const denied = await run(0);
    assert.ok(denied.attempts > 0, "the bound budget must be consulted");
    assert.equal(denied.charged, 0);
    assert.equal(denied.written, 0, "denied data must not reach the filesystem");
    const partial = await run(success.charged - 1);
    assert.ok(partial.charged < success.charged);
    assert.ok(partial.written <= partial.charged);
  });
}

for (const source of ["yq -i '.a = 2' /input", "yq --split-exp '\"out\"' '.a = 2' /input"]) {
  test(`${source} preserves counted file budgets`, async () => {
    for (const maxOutputBytes of [4, 5]) {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input", encoder.encode("a: 1\n"));
      const shell = new Shell({ fs: fs, limits: { maxOutputBytes } }).use(mikeYqCommands());
      try {
        if (maxOutputBytes === 4) {
          await assert.rejects(shell.exec(source), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
          assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input")), "a: 1\n");
          if (source.includes("-i ")) await assert.rejects(readFuseFile(fs, "/out.yml"));
          else assert.equal((await readFuseFile(fs, "/out.yml")).length, 0, "denied split output must stay empty");
        } else {
          const result = await shell.exec(source);
          assert.equal(result.exitCode, 0, result.stderr);
          const output = source.includes("-i ") ? "/input" : "/out.yml";
          assert.equal(new TextDecoder().decode(await readFuseFile(fs, output)), "a: 2\n");
        }
      } finally { await shell.dispose(); }
    }
  });
}

test("csvkit native side-file writes enforce shell output budgets", async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/book.xlsx", Uint8Array.from(Buffer.from(workbook.binary.relocated, "base64")));
    const shell = new Shell({ fs: fs, limits: { maxOutputBytes: 0 } }).use(csvkitCommands());
    try {
      await assert.rejects(shell.exec("in2csv -f xlsx --write-sheets - /book.xlsx"), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
      for (const entry of await readFuseDirectory(fs, "/")) {
        const name = Buffer.from(entry.name).toString("utf8");
        if (name.endsWith(".csv")) assert.equal((await readFuseFile(fs, "/" + name)).length, 0);
      }
    } finally { await shell.dispose(); }
  });
