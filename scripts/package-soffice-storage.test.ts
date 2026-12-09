import {readFileSync, readdirSync, existsSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {createContext, runInContext} from "node:vm";
import {createFsFromVolume, Volume} from "memfs";
import {build} from "esbuild";
import ts from "typescript";
import {beforeAll, expect, it, onTestFinished} from "vitest";
import {packageSafeLibraries} from "./package-safe.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

async function createPackedSofficeFixture() {
  const volume = new Volume();
  const write = (filename: string, bytes: string | Uint8Array) => {
    volume.mkdirSync(path.dirname(filename), {recursive: true});
    volume.writeFileSync(filename, bytes);
  };
  const copy = (source: string, target: string): void => {
    for (const entry of readdirSync(source, {withFileTypes: true})) {
      if (entry.isDirectory()) copy(path.join(source, entry.name), path.join(target, entry.name));
      else write(path.join(target, entry.name), readFileSync(path.join(source, entry.name)));
    }
  };
  const rootManifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  write("/repo/package.json", JSON.stringify({license: "MIT", dependencies: rootManifest.dependencies, devDependencies: rootManifest.devDependencies}));
  // Root shell/interpreter entries are fixtures; Soffice and its dependency closure are built artifacts.
  for (const name of ["safe-js", "safe-bash"]) {
    const exports: Record<string, {types: string; import: string}> = {".": {types: "./dist/index.d.ts", import: "./dist/index.js"}};
    if (name === "safe-bash") exports["./commands/soffice"] = {types: "./dist/commands/soffice/index.d.ts", import: "./dist/commands/soffice/index.js"};
    write(`/repo/packages/${name}/package.json`, JSON.stringify({name: `@poe-code/${name}`, private: true, type: "module", exports, devDependencies: name === "safe-bash" ? {"safe-bash-command-soffice": "*"} : {}}));
    write(`/repo/packages/${name}/README.md`, `# ${name}\n`);
    for (const extension of ["js", "d.ts"]) {
      write(`/repo/packages/${name}/dist/index.${extension}`, "export {};\n");
      if (name === "safe-bash") write(`/repo/packages/${name}/dist/commands/soffice/index.${extension}`,
        'export * from "safe-bash-command-soffice";\n');
    }
  }
  const workspaces = new Map<string, {directory: string; manifest: Record<string, unknown>}>();
  for (const name of readdirSync(path.join(root, "packages"))) {
    const filename = path.join(root, "packages", name, "package.json");
    if (!existsSync(filename)) continue;
    const manifest = JSON.parse(readFileSync(filename, "utf8"));
    workspaces.set(manifest.name, {directory: name, manifest});
  }
  const pendingWorkspaces = ["safe-bash-command-soffice"], copied = new Set<string>();
  while (pendingWorkspaces.length) {
    const workspace = pendingWorkspaces.shift()!;
    if (copied.has(workspace)) continue;
    copied.add(workspace);
    const selected = workspaces.get(workspace)!;
    for (const dependency of Object.keys({...selected.manifest.dependencies as object, ...selected.manifest.devDependencies as object}))
      if (workspaces.has(dependency)) pendingWorkspaces.push(dependency);
    const name = selected.directory;
    const directory = path.join(root, "packages", name);
    const manifest = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));
    if (name === "safe-fs") manifest.exports = Object.fromEntries(["./contracts", "./storage", "./core", "./xml"].map(route => [route, manifest.exports[route]]));
    write(`/repo/packages/${name}/package.json`, JSON.stringify(manifest));
    write(`/repo/packages/${name}/README.md`, readFileSync(path.join(directory, "README.md")));
    copy(path.join(directory, "dist"), `/repo/packages/${name}/dist`);
    if (existsSync(path.join(directory, "src"))) copy(path.join(directory, "src"), `/repo/packages/${name}/src`);
    if (name === "safe-fs") {
      copy(path.join(directory, "native"), `/repo/packages/${name}/native`);
      copy(path.join(directory, "src/native"), `/repo/packages/${name}/src/native`);
    }
    for (const notice of manifest.poeCode?.safeLibraryNotices?.["safe-bash"] ?? []) write(`/repo/packages/${name}/${notice}`, readFileSync(path.join(directory, notice)));
  }
  await packageSafeLibraries({rootDir: "/repo", outDir: "/output", version: "0.1.0", files: createFsFromVolume(volume).promises, bundle: async () => ({outputFiles: []})});
  const manifests = Object.fromEntries(["safe-fs", "safe-bash"].map(name => [name, JSON.parse(volume.readFileSync(`/output/${name}/package.json`, "utf8").toString())]));
  volume.mkdirSync("/node_modules/@poe-platform", {recursive: true});
  for (const name of ["safe-fs", "safe-bash"]) volume.symlinkSync(`/output/${name}`, `/node_modules/@poe-platform/${name}`);
  return {volume, write, copy, manifests};
}

let fixture: Awaited<ReturnType<typeof createPackedSofficeFixture>>;
beforeAll(async () => {
  fixture = await createPackedSofficeFixture();
});

it("packs the retained Soffice SDK with canonical filesystem types for an isolated consumer", () => {
  const {volume, write, manifests} = fixture;
  for (const manifest of Object.values(manifests)) expect(Object.keys(manifest.dependencies)).not.toContain("@poe-code/safe-fs");
  write("/consumer.mts", 'import {runSofficeFileCli} from "@poe-platform/safe-bash/commands/soffice"; import type {FuseFileSystem} from "@poe-platform/safe-fs/contracts"; import {createEngine} from "@poe-platform/safe-bash/ssconvert/core"; createEngine().transcode({input: {kind: "stream", source: []}, destination: {kind: "stream", sink: {async write(bytes: Uint8Array) {}}}, exportType: "csv"}, {signal: new AbortController().signal}); declare const filesystem: FuseFileSystem; runSofficeFileCli(["--cat", "/input.txt"], {filesystem, stdout: {async write(bytes: Uint8Array) {}}, stderr: {async write(bytes: Uint8Array) {}}});');
  const compilerOptions: ts.CompilerOptions = {strict: true, noEmit: true, types: [], target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, customConditions: ["workerd"]};
  const host = ts.createCompilerHost(compilerOptions);
  // Only TypeScript standard libraries may escape the published in-memory installation.
  const standardRead = host.readFile;
  const standardExists = host.fileExists;
  const libraries = path.dirname(ts.getDefaultLibFilePath(compilerOptions)) + path.sep;
  host.readFile = filename => filename.startsWith(libraries) ? standardRead(filename) : volume.existsSync(filename) ? volume.readFileSync(filename, "utf8").toString() : undefined;
  host.fileExists = filename => filename.startsWith(libraries) ? standardExists(filename) : volume.existsSync(filename);
  host.directoryExists = filename => volume.existsSync(filename) && volume.statSync(filename).isDirectory();
  host.realpath = filename => volume.realpathSync(filename).toString();
  host.getCurrentDirectory = () => "/";
  const program = ts.createProgram(["/consumer.mts"], compilerOptions, host);
  expect(ts.getPreEmitDiagnostics(program).map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))).toEqual([]);
});

it("runs retained Soffice conversions from a portable bundle with no private runtime imports", async () => {
  const {volume, write, copy, manifests} = fixture;
  const pending = Object.values(manifests).flatMap(manifest => Object.keys(manifest.dependencies ?? {}));
  const installed = new Set<string>();
  while (pending.length) {
    const name = pending.shift()!;
    if (name.startsWith("@poe-platform/") || installed.has(name)) continue;
    installed.add(name);
    const directory = path.join(root, "node_modules", name);
    const manifest = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));
    copy(directory, "/installed/" + name);
    pending.push(...Object.keys(manifest.dependencies ?? {}));
  }
  write("/consumer.js", 'export {runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries} from "@poe-platform/safe-bash/commands/soffice"; export {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-platform/safe-fs/core";');
  const select = (value: unknown, kind: string): string => {
    if (typeof value === "string") return value;
    for (const condition of ["workerd", "browser", kind === "require-call" ? "require" : "import", "default"]) {
      const target = (value as Record<string, unknown>)[condition];
      if (target !== undefined) return select(target, kind);
    }
    throw new Error("No portable export: " + JSON.stringify(value));
  };
  const result = await build({entryPoints: ["/consumer.js"], bundle: true, write: false, platform: "browser", format: "cjs", metafile: true,
    plugins: [{name: "published-soffice-only", setup(builder) {
      builder.onResolve({filter: /.*/}, args => {
        let target: string;
        if (args.path.startsWith(".") || args.path.startsWith("/")) target = path.resolve(args.resolveDir, args.path);
        else if (args.path.startsWith("#")) {
          let directory = args.resolveDir;
          while (!volume.existsSync(path.join(directory, "package.json"))) {
            const parent = path.dirname(directory);
            if (parent === directory) throw new Error("Missing package for import: " + args.path);
            directory = parent;
          }
          const manifest = JSON.parse(volume.readFileSync(path.join(directory, "package.json"), "utf8").toString());
          target = path.resolve(directory, select(manifest.imports[args.path], args.kind));
        }
        else {
          const segments = args.path.split("/");
          const name = segments.splice(0, args.path.startsWith("@") ? 2 : 1).join("/");
          let directory = name.startsWith("@poe-platform/") ? "/output/" + name.split("/")[1] : "/installed/" + name;
          for (let parent = args.resolveDir; parent.startsWith("/installed/"); parent = path.dirname(parent)) {
            const nested = path.join(parent, "node_modules", name);
            if (volume.existsSync(path.join(nested, "package.json"))) {
              directory = nested;
              break;
            }
          }
          const manifest = JSON.parse(volume.readFileSync(directory + "/package.json", "utf8").toString());
          const route = segments.length ? "./" + segments.join("/") : ".";
          if (manifest.exports !== undefined) target = path.resolve(directory, select(route === "." && !Object.keys(manifest.exports).some(key => key.startsWith(".")) ? manifest.exports : manifest.exports[route], args.kind));
          else target = path.resolve(directory, segments.length ? segments.join("/") : manifest.main ?? "index.js");
        }
        const resolved = [target, target + ".js", path.join(target, "index.js")].find(filename => volume.existsSync(filename) && volume.statSync(filename).isFile());
        if (resolved === undefined) throw new Error("Missing installed package entry: " + args.path);
        return {path: resolved, namespace: "packed"};
      });
      builder.onLoad({filter: /.*/, namespace: "packed"}, args => ({
        contents: args.path.endsWith(".wasm")
          ? `export default new WebAssembly.Module(Uint8Array.from(atob(${JSON.stringify(volume.readFileSync(args.path).toString("base64"))}), byte => byte.charCodeAt(0)));`
          : volume.readFileSync(args.path, "utf8").toString(),
        resolveDir: path.dirname(args.path), loader: args.path.endsWith(".json") ? "json" : "js"
      }));
    }}]});
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports)).toEqual([]);
  const module = {exports: {} as {createStoredZipArchive: typeof import("../packages/safe-bash-command-soffice/src/index.js").createStoredZipArchive; runSofficeFileCli: typeof import("../packages/safe-bash-command-soffice/src/index.js").runSofficeFileCli; readZipArchiveEntries: typeof import("../packages/safe-bash-command-soffice/src/index.js").readZipArchiveEntries} & Pick<typeof import("@poe-code/safe-fs/core"), "createMemoryFuseFileSystem" | "readFuseFile" | "writeFuseFile" | "readFuseDirectory">};
  runInContext("(function(module, exports) {\n" + result.outputFiles[0]!.text + "\n})(module, module.exports);", createContext({module, exports: module.exports, Uint8Array, ArrayBuffer, TextEncoder, TextDecoder, AbortSignal, AbortController, structuredClone, ReadableStream, WritableStream, TransformStream, queueMicrotask, setTimeout, clearTimeout, crypto: globalThis.crypto, atob, btoa}));
  const {runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries, createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} = module.exports;
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input.md", new TextEncoder().encode("# Packed document\nCaller-backed text"));
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "readFile" || key === "writeFile") return () => {throw new Error("whole-file fallback forbidden");};
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  for (const format of ["html", "docx", "pdf"]) {
    const result = await runSofficeFileCli(["--convert-to", format, "/input.md"], {filesystem, stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
    expect(result.exitCode).toBe(0);
    const bytes = await readFuseFile(fs, "/input." + format);
    const text = new TextDecoder().decode(format === "docx" ? readZipArchiveEntries(bytes).get("word/document.xml") : bytes);
    expect(text).toContain(format === "pdf" ? "%PDF-1.7" : "Packed document");
  }
  await writeFuseFile(fs, "/office.odt", createStoredZipArchive({"content.xml": new TextEncoder().encode("<office><text:p>Packed &amp; retained</text:p></office>")}));
  let output = "";
  const extracted = await runSofficeFileCli(["--cat", "/office.odt"], {filesystem,
    stdout: {async write(bytes) {output += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
  expect(extracted.exitCode).toBe(0); expect(output).toBe("Packed & retained\n");
  const converted = await runSofficeFileCli(["--convert-to", "html", "/office.odt"], {filesystem,
    stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
  expect(converted.exitCode).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(fs, "/office.html"))).toContain("<p>Packed &amp; retained</p>");
  const docx = await runSofficeFileCli(["--convert-to", "docx", "/office.odt"], {filesystem,
    stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
  expect(docx.exitCode).toBe(0);
  expect(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/office.docx")).get("word/document.xml"))).toContain("<w:t>Packed &amp; retained</w:t>");
  const pdf = await runSofficeFileCli(["--convert-to", "pdf", "/office.odt"], {filesystem,
    stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
  expect(pdf.exitCode).toBe(0);
  expect(new TextDecoder().decode((await readFuseFile(fs, "/office.pdf")).subarray(0, 8))).toBe("%PDF-1.7");
  await writeFuseFile(fs, "/book.xlsx", createStoredZipArchive({
    "[Content_Types].xml": new TextEncoder().encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>'),
    "_rels/.rels": new TextEncoder().encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    "xl/workbook.xml": new TextEncoder().encode('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": new TextEncoder().encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>'),
    "xl/worksheets/sheet1.xml": new TextEncoder().encode('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>'),
    "xl/sharedStrings.xml": new TextEncoder().encode('<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Packed spreadsheet</t></si></sst>')
  }));
  let sheetText = "";
  const sheet = await runSofficeFileCli(["--cat", "/book.xlsx"], {filesystem,
    stdout: {async write(bytes) {sheetText += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
  expect(sheet.exitCode).toBe(0); expect(sheetText).toBe("Packed spreadsheet\n");
  const sheetConversion = await runSofficeFileCli(["--convert-to", "txt", "/book.xlsx"], {filesystem,
    stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
  expect(sheetConversion.exitCode).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(fs, "/book.txt"))).toBe("Packed spreadsheet\n");
  for (const input of ["/book.xlsx", "/book.csv"]) for (const format of ["html", "docx", "pdf", "csv", "xlsx"]) {
    const converted = await runSofficeFileCli(["--convert-to", format, input], {filesystem,
      stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
    expect(converted.exitCode).toBe(0);
    const bytes = await readFuseFile(fs, "/book." + format);
    const text = new TextDecoder().decode(format === "docx" ? readZipArchiveEntries(bytes).get("word/document.xml") : format === "xlsx" ? readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml") : bytes);
    expect(text).toContain(format === "pdf" ? "%PDF-1.7" : "Packed spreadsheet");
  }
  for (const format of ["csv", "xlsx"]) {
    const converted = await runSofficeFileCli(["--convert-to", format, "/input.md"], {filesystem,
      stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
    expect(converted.exitCode).toBe(0);
    const bytes = await readFuseFile(fs, "/input." + format);
    expect(new TextDecoder().decode(format === "xlsx" ? readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml") : bytes)).toContain("Packed document");
  }
  for (const format of ["html", "docx", "pdf"]) {
    const converted = await runSofficeFileCli(["--convert-to", format, "/input.docx"], {filesystem,
      stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
    expect(converted.exitCode).toBe(0);
    const bytes = await readFuseFile(fs, "/input." + format);
    expect(new TextDecoder().decode(format === "docx" ? readZipArchiveEntries(bytes).get("word/document.xml") : bytes)).toContain(format === "pdf" ? "%PDF-1.7" : "Packed document");
  }
  await writeFuseFile(fs, "/slides.pptx", createStoredZipArchive({"ppt/slides/slide1.xml": new TextEncoder().encode("<p:sp><a:p><a:t>Packed slides</a:t></a:p></p:sp>")}));
  for (const format of ["txt", "html", "docx", "pdf"]) {
    const result = await runSofficeFileCli(["--convert-to", format, "/slides.pptx"], {filesystem, stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
    expect(result.exitCode).toBe(0);
    const bytes = await readFuseFile(fs, "/slides." + format);
    expect(new TextDecoder().decode(format === "docx" ? readZipArchiveEntries(bytes).get("word/document.xml") : bytes)).toContain(format === "pdf" ? "%PDF-1.7" : "Packed slides");
  }
  let docxText = "";
  const docxCat = await runSofficeFileCli(["--cat", "/input.docx"], {filesystem,
    stdout: {async write(bytes) {docxText += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
  expect(docxCat.exitCode).toBe(0); expect(docxText).toContain("Packed document");
  const docxTextConversion = await runSofficeFileCli(["--convert-to", "txt", "/input.docx"], {filesystem,
    stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
  expect(docxTextConversion.exitCode).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(fs, "/input.txt"))).toContain("Caller-backed text");
  await writeFuseFile(fs, "/scalar.ods", createStoredZipArchive({"content.xml": new TextEncoder().encode(
    '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="Data"><table:table-row table:number-rows-repeated="100"><table:table-cell office:value-type="string"><text:p>Packed ODS</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>')}));
  for (const format of ["csv", "xlsx"]) {
    const result = await runSofficeFileCli(["--convert-to", format, "/scalar.ods"], {filesystem,
      stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
    expect(result.exitCode).toBe(0);
    const bytes = await readFuseFile(fs, "/scalar." + format);
    if (format === "csv") expect(new TextDecoder().decode(bytes)).toBe('"Packed ODS"\n'.repeat(100));
    else expect(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/sharedStrings.xml"))).toContain("Packed ODS");
  }
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["book.csv", "book.docx", "book.html", "book.pdf", "book.txt", "book.xlsx", "input.csv", "input.docx", "input.html", "input.md", "input.pdf", "input.txt", "input.xlsx", "office.docx", "office.html", "office.odt", "office.pdf", "scalar.csv", "scalar.ods", "scalar.xlsx", "slides.docx", "slides.html", "slides.pdf", "slides.pptx", "slides.txt"]);
});
