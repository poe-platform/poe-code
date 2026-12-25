import { build } from "esbuild";
import { writeFile, readdir, mkdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";
import { runInNewContext, Script, createContext } from "node:vm";
import "./build-platform.mjs";
const directory = resolve(process.argv[2]);
await mkdir(directory, { recursive: true });
const { outputFiles } = await build({
  stdin: { contents: "export {bootstrap} from './src/runtime.ts'", resolveDir: process.cwd() },
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  treeShaking: true,
  plugins: [
    {
      name: "guest-only",
      setup(build) {
        build.onResolve({ filter: /^[^./]/ }, (args) => ({
          path: args.path,
          external: true,
          sideEffects: false
        }));
      }
    }
  ]
});
const { bootstrap } = await import(
  "data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64")
);
const { default: platform } = await import(pathToFileURL(resolve("dist/platform/index.js")));
await writeFile(resolve(directory, "bootstrap.js"), bootstrap);
await writeFile(resolve(directory, "platform.js"), platform);
const { default: crypto } = await import(pathToFileURL(resolve("dist/platform/crypto.js")));
await writeFile(resolve(directory, "crypto.js"), crypto);
// The resolver's filesystem calls are synchronous in the Rust host. Keep its
// package/exports algorithm shared, removing only async scheduling in this build.
const ts = (await import("typescript")).default;
const { readFile } = await import("node:fs/promises");
// Resolve the contracts entry directly: older SafeFS browser exports redirect
// it to the full filesystem runtime, which initializes unrelated host decoders.
const support = await build({
  stdin: {
    contents: `export {nodeInvocation} from './src/commands/node/options.ts'; export {nodeEnvironment} from './src/commands/node/environment.ts'; export {createModuleResolver} from './src/module-resolution.ts'; export {posixPath,resolvePath,dirname} from ${JSON.stringify(fileURLToPath(import.meta.resolve('@poe-code/safe-fs/contracts')))};`,
    resolveDir: process.cwd()
  },
  bundle: true,
  write: false,
  format: "iife",
  globalName: "__node",
  platform: "browser",
  target: "es2022",
  plugins: [
    {
      name: "synchronous-fuse",
      setup(build) {
        build.onResolve({ filter: /^safe-bash-io-engine\/internal$/ }, () => ({
          path: "usage",
          namespace: "native"
        }));
        build.onLoad({ filter: /.*/, namespace: "native" }, () => ({
          contents: "export class UsageError extends Error {}"
        }));
        build.onResolve({ filter: /^safe-bash-io-engine\/byte-encoding$/ }, () => ({
          path: "encoding",
          namespace: "encoding"
        }));
        build.onLoad({ filter: /.*/, namespace: "encoding" }, () => ({
          contents: "export const byteLength = value => globalThis.Buffer.byteLength(value);"
        }));
        build.onResolve({ filter: /^safe-bash-contracts\/path$/ }, () => ({
          path: "fuse",
          namespace: "fuse"
        }));
        build.onLoad({ filter: /\/(module-resolution|environment)\.ts$/ }, async (args) => {
          const file = ts.createSourceFile(
            args.path,
            await readFile(args.path, "utf8"),
            ts.ScriptTarget.Latest,
            true,
            ts.ScriptKind.TS
          );
          const transformed = ts.transform(file, [
            (context) => (node) => {
              const visit = (node) => {
                if (ts.isAwaitExpression(node)) return ts.visitNode(node.expression, visit);
                if (node.kind === ts.SyntaxKind.AsyncKeyword) return undefined;
                return ts.visitEachChild(node, visit, context);
              };
              return ts.visitNode(node, visit);
            }
          ]);
          const source = ts.createPrinter().printFile(transformed.transformed[0]);
          transformed.dispose();
          return { contents: source, loader: "ts" };
        });
        build.onResolve({ filter: /^@poe-code\/safe-fs\/(core|runtime-core)$/ }, (args) => {
          if (args.importer.endsWith("/module-resolution.ts"))
            return { path: "fuse", namespace: "fuse" };
        });
        build.onLoad({ filter: /.*/, namespace: "fuse" }, () => ({
          contents: `export const dirname = path => globalThis.require('path').dirname(path), resolvePath = (cwd,path) => globalThis.require('path').resolve(cwd,path), isFsError = (error,code) => error?.code === code, statFusePath = (_,path) => globalThis.require('fs').statSync(path), realpathFusePath = (_,path) => globalThis.require('fs').realpathSync(path);`
        }));
      }
    }
  ]
});
await writeFile(resolve(directory, "support.js"), support.outputFiles[0].text);
// Supply the pattern fields prepared by the same pinned formatter at build time.
// This avoids reparsing every candidate pattern inside the interpreter.
const datePatterns = {
  name: "prepared-date-patterns",
  setup(build) {
    build.onLoad(
      { filter: /intl-datetimeformat\/(index|polyfill-force)\.js$/ },
      async ({ path }) => {
        const source = await readFile(path, "utf8");
        const declaration = "function getDateTimePatternFields(format) {";
        if (!source.includes(declaration)) throw new Error("Date formatter pattern reader changed");
        return {
          contents:
            source.replace(
              declaration,
              declaration + "if(format.__patternFields) return format.__patternFields;"
            ) + (path.endsWith("/index.js") ? "\nexport {getDateTimePatternFields};" : "")
        };
      }
    );
  }
};
const licenseRoots = new Set();
for (const service of ["crypto", "codecs", "intl"]) {
  const result = await build({
    entryPoints: [`scripts/native/${service}.mjs`],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: true,
    external: ["crypto"],
    metafile: true,
    plugins: [
      datePatterns,
      {
        name: "native-codecs",
        setup(build) {
          build.onResolve({ filter: /^@poe-code\/compression$/ }, () => ({
            path: "codec",
            namespace: "native"
          }));
          build.onLoad({ filter: /.*/, namespace: "native" }, () => ({
            contents:
              'export function createByteCodec(){throw new Error("Native codecs require the portable path");}'
          }));
          build.onResolve({ filter: /^#node-codecs$/ }, () => ({
            path: "codecs",
            namespace: "codecs"
          }));
          build.onLoad({ filter: /.*/, namespace: "codecs" }, () => ({
            resolveDir: process.cwd(),
            contents: `export {Deflate,Inflate} from 'pako'; export const compress=(bytes,options)=>globalThis.__brotli('encode',bytes,options); export const decompress=(bytes,maximum)=>globalThis.__brotli('decode',bytes,{maximum});`
          }));
        }
      }
    ]
  });
  for (const input of Object.keys(result.metafile.inputs)) {
    if (input.startsWith("(disabled):")) continue;
    const parts = input.split("/"),
      index = parts.lastIndexOf("node_modules");
    if (index >= 0)
      licenseRoots.add(
        resolve(...parts.slice(0, index + (parts[index + 1].startsWith("@") ? 3 : 2)))
      );
  }
  await writeFile(resolve(directory, `service-${service}.js`), result.outputFiles[0].text);
}
const notices = [await readFile("dist/platform/LICENSES.txt", "utf8")];
for (const root of [...licenseRoots].sort()) {
  const manifest = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
  for (const filename of (await readdir(root)).sort()) {
    const name = filename.toLowerCase();
    if (["license", "copying", "notice", "copyright"].some((prefix) => name.startsWith(prefix)))
      notices.push(
        `${manifest.name}@${manifest.version} — ${filename}\n\n${await readFile(resolve(root, filename), "utf8")}`
      );
  }
}
await writeFile("dist/platform/LICENSES.txt", notices.join("\n\n"));
const locales = new Map();
const dateRuntime = await build({
  stdin: {
    contents:
      "export {DateTimeFormat,getDateTimePatternFields} from '@formatjs/intl-datetimeformat'",
    resolveDir: process.cwd()
  },
  bundle: true,
  write: false,
  format: "iife",
  globalName: "formatjs",
  platform: "node",
  plugins: [datePatterns]
});
const dateModule = new Script(dateRuntime.outputFiles[0].text);
// The shared API exposes single dates, not ranges. Avoid materializing the
// polyfill's lazy range patterns when preparing its formatting tables.
const dateData = (value, fields) => {
  if (Array.isArray(value)) return value.map((value) => dateData(value, fields));
  if (!value || typeof value !== "object") return value;
  const result = Object.fromEntries(
    Object.keys(value)
      .filter((key) => !key.startsWith("rangePatterns") && !key.startsWith("interval"))
      .map((key) => [key, dateData(value[key], fields)])
  );
  if (typeof value.rawPattern === "string") result.__patternFields = fields(value);
  if (Object.hasOwn(value, "rangePatterns")) result.rangePatterns = {};
  if (Object.hasOwn(value, "rangePatterns12")) result.rangePatterns12 = {};
  return result;
};
for (const name of ["@formatjs/intl-numberformat", "@formatjs/intl-datetimeformat"]) {
  const root = resolve(dirname(fileURLToPath(import.meta.resolve(name))), "locale-data");
  for (const filename of (await readdir(root)).filter((name) => name.endsWith(".js")).sort()) {
    const locale = filename.slice(0, -3);
    const data = JSON.parse(
      locales.has(locale) ? inflateSync(locales.get(locale)).toString() : '{"number":[],"date":[]}'
    );
    runInNewContext(await readFile(resolve(root, filename), "utf8"), {
      Intl: {
        NumberFormat: {
          __addLocaleData(...entries) {
            data.number.push(...entries);
          }
        },
        DateTimeFormat: {
          __addLocaleData(...entries) {
            data.date.push(...entries);
          }
        }
      }
    });
    if (data.date.length) {
      data.date = data.date.map((entry) => {
        const realm = createContext({ Intl });
        dateModule.runInContext(realm);
        const { DateTimeFormat, getDateTimePatternFields } = realm.formatjs;
        DateTimeFormat.__addLocaleData(entry);
        const raw = DateTimeFormat.localeData[entry.locale];
        const formats = {},
          formatAliases = {},
          seen = new Map();
        for (const [calendar, patterns] of Object.entries(raw.formats)) {
          if (seen.has(patterns)) formatAliases[calendar] = seen.get(patterns);
          else {
            seen.set(patterns, calendar);
            formats[calendar] = patterns;
          }
        }
        const calendarData = Object.fromEntries(
          Object.entries(raw.calendarData ?? {}).map(([calendar, fields]) => [
            calendar,
            Object.fromEntries(
              Object.keys(fields)
                .filter((key) => fields[key] !== raw[key])
                .map((key) => [key, fields[key]])
            )
          ])
        );
        return {
          aliases: Object.keys(DateTimeFormat.localeData),
          formatAliases,
          data: dateData({ ...raw, formats, calendarData }, getDateTimePatternFields)
        };
      });
    }
    locales.set(locale, deflateSync(Buffer.from(JSON.stringify(data))));
  }
}
const timezoneRoot = dirname(fileURLToPath(import.meta.resolve("@formatjs/intl-datetimeformat")));
let timezones;
runInNewContext(await readFile(resolve(timezoneRoot, "add-all-tz.js"), "utf8"), {
  Intl: {
    DateTimeFormat: {
      __addTZData(data) {
        timezones = data;
      }
    }
  }
});
const zoneNames = [];
for (const zone of timezones.zones) {
  const name = zone.slice(0, zone.indexOf("|"));
  zoneNames.push(name);
  locales.set(
    `tz:${name}`,
    deflateSync(
      Buffer.from(
        JSON.stringify({
          abbrvs: timezones.abbrvs,
          offsets: timezones.offsets,
          zones: [zone],
          future: { [name]: timezones.future[name] }
        })
      )
    )
  );
}
locales.set("tz:names", deflateSync(Buffer.from(JSON.stringify(zoneNames))));
const chunks = [];
let offset = 0,
  index = "fn locale_data(name: &str) -> Option<&'static [u8]> { match name {\n";
for (const [locale, source] of locales) {
  const bytes = source;
  chunks.push(bytes);
  index += `${JSON.stringify(locale)} => Some(&include_bytes!(concat!(env!("OUT_DIR"),"/locales.bin"))[${offset}..${offset + bytes.length}]),\n`;
  offset += bytes.length;
}
await writeFile(resolve(directory, "locales.bin"), Buffer.concat(chunks));
await writeFile(resolve(directory, "locales.rs"), index + "_ => None }}\n");

await writeFile(resolve(directory, "LICENSES.txt"), notices.join("\n\n"));

// Prepare an invocation-free heap with the exact engine shipped to Rust. No
// filesystem, environment, clock, keys, or user code is captured in this image.
const { default: loader } = await import("../engine/loader.mjs");
const engine = await loader({ wasmBinary: await readFile("engine/quickjs.wasm") });
const runtime = engine._QTS_NewRuntime();
const context = engine._QTS_NewContext(runtime, 0);
engine._QTS_RuntimeSetMaxStackSize(runtime, 512 * 1024);
const allocText = (text) => {
  const bytes = Buffer.from(text + "\0");
  const pointer = engine._malloc(bytes.length);
  engine.HEAPU8.set(bytes, pointer);
  return pointer;
};
const readText = (pointer) =>
  Buffer.from(engine.HEAPU8.subarray(pointer, engine.HEAPU8.indexOf(0, pointer))).toString();
const stringValue = (text) => {
  const pointer = allocText(text);
  const result = engine._QTS_NewString(context, pointer);
  engine._free(pointer);
  return result;
};
const valueText = (value) => {
  const pointer = engine._QTS_GetString(context, value);
  const result = readText(pointer);
  engine._QTS_FreeCString(context, pointer);
  return result;
};
engine.callbacks = {
  freeHostRef() {},
  shouldInterrupt() {
    return 0;
  },
  callFunction(_asyncify, _context, _this, _argc, argv) {
    const operation = valueText(engine._QTS_ArgvGetJSValueConstPointer(argv, 0));
    const args = JSON.parse(valueText(engine._QTS_ArgvGetJSValueConstPointer(argv, 1)));
    let value;
    switch (operation) {
      case "localeData":
        value = locales.has(args[0]) ? inflateSync(locales.get(args[0])).toString() : null;
        break;
      case "encode":
        value = [...Buffer.from(args[0], args[1])];
        break;
      case "decode": {
        const buffer = engine._QTS_ArgvGetJSValueConstPointer(argv, 2);
        const length = engine._QTS_GetArrayBufferLength(context, buffer);
        const pointer = engine._QTS_GetArrayBuffer(context, buffer);
        try {
          value = Buffer.from(engine.HEAPU8.subarray(pointer, pointer + length)).toString(args[0]);
        } finally {
          engine._free(pointer);
        }
        break;
      }
      case "byteLength":
        value = Buffer.byteLength(args[0], args[1]);
        break;
      case "isEncoding":
        value = Buffer.isEncoding(args[0]);
        break;
      default:
        throw new Error(`Unexpected snapshot host operation: ${operation}`);
    }
    return stringValue(JSON.stringify({ value }));
  }
};
const evaluate = (source) => {
  const code = allocText(source),
    filename = allocText("[node bootstrap]");
  const value = engine._QTS_Eval(context, code, Buffer.byteLength(source), filename, 0, 0);
  engine._free(code);
  engine._free(filename);
  const exception = engine._QTS_ResolveException(context, value);
  if (exception) throw new Error(valueText(exception));
  engine._QTS_FreeValuePointer(context, value);
};
const global = engine._QTS_GetGlobalObject(context);
const name = allocText("__native");
const native = engine._QTS_NewFunction(context, name, 2, 0, 1);
engine._free(name);
const key = stringValue("__native");
engine._QTS_SetProp(context, global, key, native);
for (const value of [global, key, native]) engine._QTS_FreeValuePointer(context, value);
evaluate(`${support.outputFiles[0].text}
globalThis.__cryptoSource=${JSON.stringify(crypto)};
${await readFile("src/native-prelude.js", "utf8")}
const __config={cwd:'/',env:{},argv:[],filename:'/[entry]',moduleMode:false};
globalThis.__builtinExports=${bootstrap}(__config,${JSON.stringify(platform)});
globalThis.__modules=__node.createModuleResolver(null,null,path=>require('fs').readFileSync(path,'utf8'),()=>{},new Map(),new Set(Object.keys(__builtinExports)));`);
for (const service of ["crypto", "codecs", "intl"]) {
  const source = await readFile(resolve(directory, `service-${service}.js`), "utf8");
  evaluate(
    service === "intl"
      ? `((original)=>{globalThis.Intl={};${source};globalThis.Intl=original;})(globalThis.Intl)`
      : source
  );
}
evaluate("void require('crypto').pbkdf2Sync;");
engine._QTS_RuntimeEnableInterruptHandler(runtime);
engine._QTS_RuntimeEnableModuleLoader(runtime, 1);
engine._QTS_EnablePromiseRejectionTracker(context);
const header = Buffer.alloc(8);
header.writeUInt32LE(runtime, 0);
header.writeUInt32LE(context, 4);
await writeFile(
  resolve(directory, "snapshot.bin"),
  deflateSync(Buffer.concat([header, engine.HEAPU8]))
);
engine._QTS_FreeContext(context);
engine._QTS_FreeRuntime(runtime);
