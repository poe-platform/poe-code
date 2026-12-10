# Embedded Node with QuickJS-NG

Run JavaScript in QuickJS-NG 0.18.0 with the same safe-fs filesystem and command registry as your safe-bash shell. Guest code receives virtual Node APIs; it cannot load native Node modules or start host processes. `nodeCommands()` and `createNodeCommand()` use this engine by default. An explicit `{ runtime }` retains the SafeJS adapter; `{ provider }` retains the trusted worker adapter.

```ts
import { Shell, createMemoryFuseFileSystem, standardCommands } from '@poe-platform/safe-bash';
import { nodeCommands } from '@poe-platform/safe-bash/commands/node';

const shell = new Shell({ fs: createMemoryFuseFileSystem() })
  .use(standardCommands())
  .use(nodeCommands());
const result = await shell.exec(`node -e 'const fs = require("fs"); fs.writeFileSync("/answer", "42"); console.log(require("child_process").execSync("cat /answer", {encoding:"utf8"}));'`);
console.log(result.stdout); // 42
```

| Capability | Supported interface |
| --- | --- |
| JavaScript | QuickJS-NG ECMAScript, `node -e`, `node -p`, virtual script files, stdin scripts, `--` |
| Modules | CommonJS `require`, ES modules in `.mjs` files or `--input-type=module`, dynamic imports and top-level `await`; explicit virtual filenames and bundled package names |
| Libraries | Consumer-selected guest bundles; ordinary `import ... from 'package'` and `require('package')`; no runtime installation |
| Files | `fs.readFileSync`, `writeFileSync`, `existsSync`, `statSync`, `lstatSync`, `readdirSync`, `mkdirSync`, `realpathSync`, `readlinkSync`, `openSync`, `readSync`, `writeSync`, `closeSync`; callback-based and promise-based `readFile`/`writeFile`/`stat`/`lstat`/`readdir`; `createReadStream`/`createWriteStream`; `node:` aliases |
| Processes | `child_process.execSync` through safe-bash `sh -c`; `execFileSync` through literal safe-bash dispatch; `encoding`, `input`, `cwd`, and `env` options |
| Data | `Buffer.from`, `alloc`, `concat`, byte length/encoding checks, shared slices, 8/16/32-bit integer and 32/64-bit floating-point reads/writes, bounded string writes; `TextEncoder`, streaming `TextDecoder` |
| Paths | POSIX `resolve`, `join`, `dirname`, `basename`, `extname`, `relative`, `isAbsolute`; `node:path` alias |
| Builtins | Incremental MD5/SHA-1/SHA-256/SHA-384/SHA-512 and HMAC, random bytes/UUIDs, virtual `os`, `util.inherits`, basic `util.format`/`inspect`, file URLs and basic assertions |
| Streams | `stream` / `stream/promises`: Readable, Writable, Transform, Duplex, PassThrough, pipelines, backpressure and async iteration; `events` and `string_decoder` |
| Compression | Synchronous, callback-based and streaming `zlib` raw DEFLATE, zlib and gzip compression/decompression, plus automatic zlib/gzip decoding |
| I/O | `process.stdin` Readable and `process.stdout`/`stderr` Writable streams; `console.log`/`error`; `fs.readFileSync(0)` consumes stdin, `fs.writeFileSync(1/2, bytes)` writes stdout/stderr |
| Context | Virtual `process.argv`, `process.env`, `process.cwd()`, `process.chdir()`, read-only `process.umask()`, `process.exitCode` |

The companion package bundles these eight npm packages. Select the ones your application needs; core Node includes no document libraries.

| Bundled package | What it does |
| --- | --- |
| `pdf-lib` | Create and edit PDFs, forms and attachments |
| `pdfjs-dist` (PDF.js) | Read PDFs and extract text; no canvas rendering |
| `docx` | Create and patch Word documents |
| `pptxgenjs` | Generate PowerPoint slides and editable charts |
| `jszip` | Read, edit and create ZIP archives |
| `react` | Build component trees and share context |
| `react-dom` (`react-dom/server`) | Render React to static markup or Web Streams |
| `react-icons` | Supply SVG icon catalogs for React |

Select packages once when constructing the command:

```ts
import { pdfLib, docx } from '@poe-platform/safe-bash-node-libraries';
shell.use(nodeCommands({ libraries: [pdfLib, docx], replace: true }));
// Guest scripts use ordinary imports:
// import { PDFDocument } from 'pdf-lib';
// import { Document, Packer } from 'docx';
```

The companion exports `baseline` for the complete curated set and individual PDF, DOCX, PowerPoint, React/icon and ZIP selections. Only registered names resolve; duplicate shared dependencies are reused and conflicting registrations fail at setup. Each library exports a map from package names to async loaders returning `{ source, names }`, where `source` is guest CommonJS code (also for registered `.json` package subpaths) and `names` lists its named exports for ESM, including string keys such as `"hyphen-name"`. Host loaders never receive guest state or execute the supplied source. Source bytes count against the command budget. Pending consumer loaders stop blocking the invocation on cancellation, cleanup or deadline; late loader results are ignored.

We have also tested workflows with the packages below using consumer-prepared bundles. **These are not included in the baseline.** Some need browser entrypoints, extra assets or higher execution limits; successful workflows do not imply support for every package API.

| Additional package | Tested use |
| --- | --- |
| `exceljs` | Create, read and stream Excel workbooks |
| `@e965/xlsx` (SheetJS) | Read and write spreadsheet data |
| `pdfkit` | Generate streamed PDFs, including encrypted documents |
| `pdfmake` | Generate PDFs from document definitions |
| `mammoth` | Convert Word documents to HTML or text |
| `echarts` | Render charts as SVG |
| `pngjs` (browser build) | Encode and decode PNG images |
| `jpeg-js` | Encode and decode JPEG images |
| `jimp` (browser build) | Resize, crop and transform image bytes |
| `archiver` | Create ZIP archives from virtual files |
| `unzipper` | Stream and extract ZIP entries |
| `yazl` | Write ZIP and ZIP64 archives |
| `yauzl` | Read ZIP and ZIP64 archives lazily |
| `fast-glob` | Find virtual files using glob patterns |
| `@fast-csv/parse` | Parse CSV files and streams |
| `@fast-csv/format` | Format CSV rows and streams |
| `ajv` | Compile JSON schemas and validate data |
| `mathjs` | Matrix algebra, symbolic math and precise arithmetic |
| `typescript` (5.9.3) | Type-check and compile virtual TypeScript projects |
| `@babel/standalone` | Transform JavaScript, TypeScript and JSX |
| `cheerio` (browser build) | Query and edit HTML |
| `handlebars` | Render templates with helpers |
| `@xmldom/xmldom` | Parse, edit and serialize XML |
| `sass` | Compile Sass with virtual-file imports |
| `less` | Compile Less with imports and source maps |
| `postcss` | Transform CSS and produce source maps |
| `protobufjs` | Encode and decode Protocol Buffers |
| `avsc` | Read and write Avro records and containers |
| `apache-arrow` | Read and write columnar Arrow data |
| `bson` | Encode and decode BSON documents |
| `cbor` | Encode and decode CBOR values |
| `cbor-x` | Serialize CBOR records and cyclic objects |
| `msgpackr` | Serialize MessagePack records and cyclic objects |
| `uuid` (8.x) | Generate UUIDs using cryptographic randomness |
| `nanoid` | Generate compact random identifiers |

Sharp and `@react-pdf/renderer` are not supported: their native/WASM requirements remain unavailable in the guest. TypeScript 7's native compiler is also unsupported; the TypeScript workflow above uses the JavaScript compiler.

The docx selection supports streamed template patching, including placeholders split across text runs and image replacement in the document body, headers and footers. SVG replacements include explicit PNG fallbacks and preserve template dimensions and links. The 31-byte read-chunk stress workflow uses `limits.operations: 10000`; larger chunks reduce scheduling overhead.

With the corresponding libraries selected, PptxGenJS can write decks and read local image paths directly from the virtual filesystem. Tested workflows include combo/pie charts with editable embedded XLSX data, master-layout text, speaker notes and hyperlinks. Direct SVG embedding preserves the SVG, but PptxGenJS supplies a placeholder PNG preview on Node, matching its native behavior. React selections include the standard JSX runtime subpaths for production JSX compilation. Render React icons using `require("react-dom/server").renderToStaticMarkup(...)`; icon catalogs use their usual subpaths such as `react-icons/fa`. With the shell’s `rsvg-convert` command registered, convert SVG icons to PNG through `child_process.execFileSync` and add those PNG paths to slides. The prepared ReactDOM edge renderer also supports `renderToReadableStream`, Suspense and cancellation; its Node-specific `renderToPipeableStream` API and DOM rendering are unavailable. JSZip accepts Node streams as file contents and emits compressed archives through `generateNodeStream`; stream failures propagate through the pipeline.

Consumer-prepared ExcelJS browser bundles support workbook creation and reload with formatting, formulas and merges. Its Node streaming-writer subpath (`exceljs/lib/stream/xlsx/workbook-writer`) also writes directly to virtual files and includes images read from virtual paths; a 100-row Unicode workbook is verified with `limits.operations: 10000`.

Consumer-prepared PDFKit 0.21 Node bundles can stream text and PNG images to virtual files. Select browser-compatible asset conditions when bundling and register the standard fonts the script uses; embedded TrueType fonts also work. The verified two-page Unicode-font workflow needs a higher operation allowance (`limits.operations: 100000`). PDF/A color-profile assets and unchanged Node asset loading are not qualified.

Consumer-prepared PNGJS 7.0.0 can register its `pngjs/browser` build under the ordinary guest name `pngjs`. This build supplies its own JavaScript compression and supports synchronous/streaming PNG files, 8/16-bit output, palette/interlaced input and CRC validation. The regular Node entry still requires unsupported native zlib internals. Pixel roundtrips have been independently decoded; this is an optional selection, outside the baseline bundle.

Consumer-prepared ExcelJS 4.4.0 Node bundles support `Workbook.xlsx.writeFile` and `readFile` against virtual paths, as well as the streaming writer. These workflows use 10,000 operations. Its streaming reader uses virtual temporary files when worksheets precede shared strings. Completed reads, early loop termination and ordinary uncaught errors remove these files; cancellation and exhausted budgets may leave temporary paths for the application to clean up. The temporary directory must already exist; select it with guest `TMPDIR`.

`util.promisify` converts error-first callbacks to promises, preserves the receiver and function metadata, and honors `util.promisify.custom`. Without a custom hook it resolves the first success value; Node's internal named-result metadata and promise-return deprecation warnings are not implemented. Prepared Fast CSV bundles format and parse quoted Unicode files and streams, including three-byte reads and asynchronous row transforms. Use `pipeline(createReadStream(path), parser)` to catch source-file errors: Fast CSV's `parseFile` helper does not forward them to the parser, also on native Node.

Consumer-prepared fast-glob 3.3.3 traverses virtual directories through synchronous, promise and stream APIs. Patterns, exclusions, hidden/Unicode paths, symlinks and stat results match native Node against the same in-memory fixture. Provider errors propagate unless the library suppresses them; invocation budgets still terminate recursive symlink traversal and release directory handles. This remains an optional consumer selection.

Consumer-prepared Yazl 3.3.1 and Yauzl 3.4.0 bundles create and read virtual ZIP/ZIP64 files, including streamed files, Unicode names, stored binary entries, comments and empty entries. Yauzl supports lazy file reads, caller-owned descriptors and explicit early close. `fs.fstatSync`/callback `fs.fstat` observe retained virtual file descriptors even after pathname replacement; positional callback `fs.read(fd, buffer, offset, length, position, callback)` preserves byte views and the descriptor cursor. These packages are optional selections, not added to the baseline bundle.

Consumer-prepared Avro bundles (`avsc`, or the smaller `avsc/etc/browser/avsc-types` schema entry) encode and decode records with floating-point values, binary fields, unions and nested values. The Node entry also creates compressed container files, extracts headers and streams records from virtual files with 10,000 operations. Serialized bytes and containers are checked against native Avro. `util.debuglog` honors the invocation's initial `NODE_DEBUG` selection; `util.deprecate` preserves wrapped calls and constructors and schedules bounded stderr warnings, with `noDeprecation`/`throwDeprecation` support. Warning events and trace flags are unavailable. React PDF's Yoga renderer requires guest WebAssembly and remains unavailable even after fonts are bundled.

PDF.js supports parsing, page information, metadata and text extraction from bytes (`getDocument({ data: bytes })`) or virtual files (`getDocument({ url: '/report.pdf' })`, including file URL objects). Sequential and ranged reads use the configured filesystem. Its bundled worker runs in-process. Prepared standard fonts and binary CMaps can be read from virtual paths supplied through `standardFontDataUrl` and `cMapUrl` (`cMapPacked: true`); the application supplies assets matching its PDF.js version. Canvas rendering, network fetching and guest WASM remain unsupported. Guest web primitives include Blob, structured cloning with ArrayBuffer transfer, URL, DOMException, AbortController and Web Streams; they do not grant network access.

`crypto.getRandomValues` and `crypto.randomUUID` are available globally and through `node:crypto.webcrypto`; `node:crypto.getRandomValues` also accepts integer typed arrays. Random fills preserve the supplied view, use host cryptographic randomness and obey both the 65,536-byte Web Crypto ceiling and invocation budgets. `node:crypto.randomFillSync` and callback-based `randomFill` also fill ArrayBuffers, DataViews and floating-point views, with offsets and sizes measured in typed-array elements. They support prepared Nano ID 3.x secure pools and its `nanoid/async` entry and UUID 8.x generation, including random requests larger than the Web Crypto ceiling under the invocation budget. `SubtleCrypto` is unavailable. Prepared PDFKit encryption interoperates with PDF.js for RC4, AES-128 and AES-256 documents, including user/owner passwords, retry callbacks and cancelling a pending password prompt. Password text follows PDFKit's own encoding/SASLprep restrictions.

`process.getBuiltinModule(name)` returns only available guest builtins, with the same identity as `require`/imports; unknown or unavailable modules return `undefined`. It cannot load consumer packages or host modules. CommonJS and ES module package imports share an invocation-local cache. Bundled libraries and builtins support named/default imports; local `.cjs` and `.json` files support default imports. `module.createRequire` accepts an absolute virtual filename or file URL and resolves through the same cache, builtins and selected packages. Unsettled top-level `await` fails the command. General package-directory resolution is unavailable.

`fs` path APIs accept virtual path strings and file URL objects. File URLs are decoded before scheduling; remote hosts, non-file schemes and encoded slashes are rejected. `Readable.toWeb` bridges guest Node streams to Web Streams with backpressure, cancellation and copied byte buffers. Other Node/Web stream adapters remain unavailable.

`fs.realpathSync` and callback `fs.realpath` resolve virtual paths and symlinks, with string or Buffer output encodings. The legacy forms normalize `..` before following links; their `.native` variants follow links before traversing `..`. Both use the configured virtual filesystem and never access host paths.

File descriptors support callback `open`/`close` and synchronous operations with string open flags (`r`, `r+`, `w`, `wx`, `w+`, `wx+`, `a`, `ax`, `a+`, `ax+`), their numeric equivalents (including exclusive creation without `O_TRUNC`), numeric modes, byte-view reads/writes, string writes and explicit positions. `readFileSync(fd)` and `writeFileSync(fd)` share the descriptor cursor and leave it open. Explicit positions leave that cursor unchanged; positioned streams also maintain their own position. Append writes use the filesystem's atomic append receipt; if it supplies no position, subsequent implicit reads fail with `ESPIPE`. Descriptor 0 reads the shared stdin cursor, and 1/2 write stdout/stderr; these are nonseekable and cannot be closed. Use the virtual open-flag values exported by `fs.constants` or `constants`; other numeric flag combinations and options-object read/write overloads are unavailable. `statSync.mode` combines the provider's permission bits with its file type, and stays absent when the provider supplies no mode. The `fileBytes` limit counts cumulative reads plus writes per retained descriptor.

`stat` follows the final symlink; `lstat` reports the link itself. Synchronous, callback and promise forms return `fs.Stats` instances with numeric sizes and provider-supplied access/modification/change times as milliseconds and guest Dates. Missing timestamps stay absent. Synchronous `throwIfNoEntry: false` returns `undefined` for missing paths; BigInt stat options are unsupported. Callbacks run after current microtasks, and their thrown errors or rejected promises fail the invocation.

`fs.readdirSync`, callback-based `fs.readdir` and `fs.promises.readdir` return names or `Dirent` objects with `withFileTypes: true`. They preserve symlink types, expose the supplied parent path, and support string encodings or `encoding: "buffer"` for exact filename bytes. Directory pages and handles belong to the invocation; encoded directory results obey `fileBytes`. The `recursive` option is unsupported; libraries can walk subdirectories through repeated reads. Archiver verifies nested files, hidden files, empty directories and preserved symbolic links with 10,000 operations. Unzipper supports event-based parsing and promise pipelines with async iteration, including streamed ZIP descriptors split across file reads. `readlinkSync` reads the stored target without following the final link, including exact target bytes with `encoding: "buffer"`; target size obeys `fileBytes`. Consumer-prepared TypeScript 5.9.3 can discover, type-check and emit a virtual ES2022 project when its standard-library declaration files are supplied in the filesystem; a two-file project is verified with 10,000 operations and a 15-second deadline. Compiler watch mode remains unqualified.

`process` supports guest EventEmitter listeners and Node’s object tag so bundled packages select their Node scheduling paths. Its `exit` event runs after queued work and on ordinary uncaught guest errors. Listeners can perform synchronous virtual I/O; work they schedule is abandoned. Cancellation, deadlines and exhausted operation/output budgets skip guest exit cleanup, while host-owned handles are still released. `beforeExit`, OS signals and `process.exit()` remain unavailable.

`fs.accessSync`, callback `fs.access` and `fs.promises.access` use provider permission checks with `F_OK`, `R_OK`, `W_OK` and `X_OK`. `fs.unlinkSync` and callback `fs.unlink` remove files and links without following the final link. `fs.rmdirSync` removes empty directories only; recursive/retry options are unavailable. `os.constants.errno` exposes `ENOENT` and `EBADF`, with matching negative values on guest errors, independently of host errno numbering.

`process.umask()` reports zero: Node applies no additional permission mask. Provider creation defaults and explicitly supplied modes remain authoritative. Setting a process mask is unsupported and throws `ERR_METHOD_NOT_IMPLEMENTED`. The host process mask is never read or changed.

`zlib` provides `deflateSync`, `inflateSync`, `deflateRawSync`, `inflateRawSync`, `gzipSync`, `gunzipSync` and `unzipSync`, plus their callback-based counterparts. Inputs may be strings, ArrayBuffers or byte views; results are guest Buffers. Whole-buffer options include `level`, `chunkSize` and `maxOutputLength`. Codec input and output each obey `fileBytes`; `maxOutputLength` can impose a smaller catchable limit. Callbacks run after the current microtasks; their errors and returned rejections fail the invocation. Corrupt and truncated streams report `Z_DATA_ERROR` and `Z_BUF_ERROR`.

The corresponding Transform constructors (`DeflateRaw`, `Gzip`, and others) and `create*` factories support subclasses, pipelines, backpressure and cancellation. Each codec transfers at most 64 KiB per operation and counts cumulative input and output independently against `fileBytes`. Stream options include `level`, `chunkSize`, byte-stream high-water marks and `signal`; streams require automatic destruction. Destruction and invocation cleanup close retained codecs. Dictionaries, custom window sizes, explicit flush/reset controls and native codec handles are unavailable.

Node streams run inside the guest using the pure JavaScript `readable-stream` implementation. Pipelines support cancellation and propagate stream errors. `process.nextTick` and stream callbacks share an invocation-owned queue. CommonJS drains ticks before Promise jobs; ESM entry runs within the microtask phase. Ticks scheduled by Promise jobs wait for that phase to finish. Preloads follow the corresponding startup order, and recursive ticks remain subject to operation, memory and time limits. Buffer.write supports UTF-8, UTF-16LE, Latin-1/ASCII, hex and base64/base64url, encodes only the writable prefix, and preserves complete UTF-8 characters. Legacy new Buffer(string, encoding) also preserves string bytes for older npm dependencies. Buffer `indexOf`, `lastIndexOf` and `includes` search byte patterns and encoded strings with Node offset semantics, including UTF-16 code-unit searches. Buffer copies support overlapping views; `alloc`, `allocUnsafe` and `allocUnsafeSlow` also accept constructor calls used by libraries such as CBOR-X. Unsafe allocators still return zero-filled guest memory.

ReadStream and WriteStream support direct calls, function-style subclasses and class-style subclasses. File streams use retained virtual filesystem handles and transfer at most 64 KiB per operation. They support encodings, inclusive read ranges, positional writes, append and exclusive creation, backpressure, `close()` and byte counters. Write streams accept `defaultEncoding` for string chunks; `encoding` and explicit per-write encodings take precedence. Numeric `mode` overrides the filesystem's configured creation permissions; omitting it preserves those defaults. Streams automatically close; injected `fd`/`fs` options and `autoClose: false` are rejected. File limits apply to transferred bytes and write positions, and failures can leave a written prefix. Invocation completion waits for handle cleanup and flushes unfinished output streams on success. Parent cancellation reaches an in-flight filesystem operation; guest `AbortSignal` callbacks run between filesystem calls because each call suspends the guest context.

This embedded profile provides virtual I/O, not the full Node.js runtime. Promise continuations and scheduled `setTimeout`/`setImmediate` callbacks finish before the command returns, including filesystem writes performed after `await`; a rejected Promise returned by the entry script or a scheduled callback fails the command. Uncaught callback errors retire pending timers. Unhandled Promise rejections fail the command after the current microtasks drain, before another timer or successful return; handlers registered within that microtask turn are honored. The `timers` and `node:timers` modules expose the same guest `setTimeout`, `clearTimeout`, `setImmediate` and `clearImmediate` functions as the globals. Timers use numeric identifiers; intervals, `timers/promises` and Node's `Timeout` object methods are unavailable. Filesystem `readFile`/`writeFile` callbacks run after the current microtasks and finish before the command returns. Callback errors and returned Promise rejections fail the command. General npm resolution, native addons, other callback-based filesystem APIs and asynchronous process APIs are unsupported. Direct HTTPS requests fail with an explicit network-unavailable error; use the shell’s separately configured network commands when needed. Buffer and file encodings include UTF-8, UTF-16LE, base64/base64url, hex, Latin-1 and ASCII. TextDecoder supports host text labels, streaming, fatal errors and BOM handling; bytes are copied through the bounded bridge. Filesystem permissions and remote access come from the shell's configured safe-fs provider; no ambient host filesystem is installed. `execFileSync` arguments are passed literally, without shell interpolation. Children inherit the current guest environment unless `env` is supplied; an explicit environment replaces it. Child `cwd` resolves within the virtual filesystem and leaves the parent unchanged. `process.chdir()` changes the guest working directory for files, path resolution and child commands; module-relative imports keep their original roots. Binary input is supported. Stderr is forwarded to the parent and captured. Nonzero child status throws an error with `status`, `signal`, `stdout`, `stderr`, and `output`; captured streams use the requested encoding or remain Buffers.

Each invocation owns a fresh QuickJS WASM instance. `nodeCommands({ limits, replace })` configures finite positive budgets: `memoryBytes` (64 MiB guest heap, including large icon catalogs), `sourceBytes` (16 MiB including loaded modules and icon catalogs), `fileBytes` (4 MiB per data operation), `outputBytes` (1 MiB for command output and separately for aggregate captured child output), `operations` (1,000 bridge calls), and `timeoutMs` (5,000). The deadline interrupts guest computation and signals filesystem and child operations; host providers must cooperate with cancellation. These are guest/operation budgets, not a host process RSS limit. Use `replace: true` when intentionally replacing an existing Node command.

The default public command entry accepts `{ libraries, limits, replace }`. The explicit `@poe-platform/safe-bash/commands/node/quickjs` entry also exports `createNodeCommand`, `createNodeCommands`, `NodeCommandsOptions`, `NodeLibrary` and `NodeLimits`.

CLI preloads (`--require`/`-r`), virtual environment files (`--env-file`, `--env-file-if-exists`) and syntax checks (`--check`/`-c`) are supported. Syntax checks do not execute imports or preloads. Source maps (`--enable-source-maps`) currently require the explicit SafeJS adapter. Basic assertions cover primitives, plain objects, arrays, dates and regular expressions; they are not full Node assertion parity.

File and inline programs can read piped data through `process.stdin` or
`fs.readFileSync(0)`. Both consume the same source; a stream may retain prefetched
bytes in its own buffer. When stdin supplies the program itself, it is already
consumed. Input transfers and output writes cross the bridge in chunks of at most
64 KiB. Input producers close on early destruction or invocation completion;
unused input stays unopened. The input byte budget is cumulative. Standard output
supports callbacks, backpressure and corking; console output uses the same queue.
Ordinary `.pipe(process.stdout)` leaves stdout open, while explicit `.end()` and
`pipeline()` can finish it. Binary output survives shell pipes and redirects.
Host I/O suspends the guest until it completes; these streams do not add concurrent
guest execution or TTY support.

## Explicit SafeJS adapter

Pass `{ runtime }` to keep the SafeJS interpreter. The following API and limits apply only to that explicit adapter. Legacy `safeJsCommands` names still register `node`; without a runtime they use the default NG engine.

```ts
import { Shell, createMemoryFuseFileSystem, nodeCommands } from "poe-code/safe-bash";
import { Budget, run, makeFsModule, declareHostOperation, parseSourceModule } from "poe-code/safe-js";

const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(nodeCommands({
  runtime: {
    run, makeFsModule, declareHostOperation, parseSourceModule,
    createBudget: options => new Budget(options),
  },
}));
try {
  const result = await shell.exec("node -p '1 + 2'");
  console.log(result.stdout);
} finally {
  await shell.dispose();
}
```

### SafeJS programs and I/O

- `node -e SOURCE` / `--eval` evaluates JavaScript; `node -p EXPRESSION` /
  `--print` prints the expression, including `undefined`. Objects print as JSON,
  not Node's inspection format. Console formatting uses SafeJS, not Node format strings.
- `node --require ./setup.cjs` / `node -r ./setup.cjs` runs a virtual CommonJS
  module before the program. Repeat the flag to run preloads in order;
  `--require=PATH` and `-rPATH` also work. Preload paths resolve from virtual cwd,
  including for file entries in another directory. Use explicit `.cjs`, `.js`,
  or `.json` paths, or the supported builtin names below. Check mode skips
  preloads. No host modules or environment-driven preloads are loaded.
- `node --enable-source-maps` maps guest error stacks through version 3 source
  maps from `sourceMappingURL` comments. Maps may be inline JSON data URLs or
  files in the explicit VFS, resolved relative to the program (or virtual cwd
  for eval/stdin). `sourceRoot` and mapped line/column positions are honored.
  Missing, invalid, remote, and indexed maps retain generated locations; maps
  never grant filesystem or network access. Map reads share source byte limits,
  deadlines, and cancellation. Decoded entries and filenames obey array, string,
  and data limits. The injected `run` must honor the optional
  `sourceLocation` diagnostic callback, as the SafeJS implementation does.
- `node --check FILE` / `node -c FILE` checks the complete source without running
  statements or resolving imports. Omit `FILE` or use `-` to check stdin;
  `--input-type=module`, `--input-type=commonjs`, and `--` remain available. Inject `parseSourceModule` as
  shown above. Valid syntax returns 0 with no output; invalid syntax returns 1
  with a diagnostic. Check mode cannot be combined with eval or print.
- `node FILE` reads a virtual file, including `.js` files. `node -` and bare
  `node` read source from stdin once, leaving no guest input. File and inline
  programs retain stdin for data. `--` ends command-option parsing.
- `node --input-type=commonjs` runs eval, print, or stdin source as an interpreted
  Script with invocation-local `module` and `exports`, the virtual `require`
  helpers below, `__filename` (`[eval]` or `[stdin]`), and `__dirname` (`.`).
  Reassigning `module.exports` leaves the original `exports` reference intact.
  Static imports, exports, and top-level `await` fail before guest statements run;
  async functions and callbacks remain available. The flag cannot select a file.
- `process.argv` starts with `/virtual/bin/node`, then the absolute filename or
  `-` for file/stdin programs, then supplied arguments. Eval/print omit a filename.
- `process.cwd()` and `process.env` expose virtual state, never host state.
  Environment edits remain local to one invocation. Set `process.exitCode` to an
  integer from 0–255; it is applied when the program finishes normally.
- `__dirname` is `.` for eval, print, and stdin programs, and the absolute virtual
  parent directory for `.js` and `.cjs` files. It is absent with
  `--input-type=module` and in `.mjs` files.
- `TextEncoder` encodes UTF-8 into guest `Uint8Array` values; `encodeInto`
  writes complete code points into a supplied byte view and reports bytes written.
- `Buffer` provides guest-owned bytes with `from`, `alloc`, `concat`, `byteLength`,
  `isBuffer`, and `isEncoding`, plus encoding-aware `toString`, shared `slice` /
  `subarray` views, `equals`, and `toJSON`. String encodings follow Node, including
  UTF-8, hex, base64, base64url, ASCII, Latin-1, and UTF-16LE. Copies and views
  remain inside the interpreter and obey its array, string, and data limits.
  Native Buffer capabilities and the remaining Node Buffer methods are not supplied.
- `process.stdin.readText()` and `readBytes(size?)` read bounded input;
  `process.stdout.write(text)` and `process.stderr.write(text)` are async writes.
  Await I/O; these helpers do not implement Node's event-driven stream API.
- `setTimeout(callback, delay?, ...args)` schedules guest callbacks, including
  during top-level `await`; `clearTimeout(id)` cancels them. The command waits for
  pending callbacks and nested timers before applying `process.exitCode`.
  Delays use Node's integer millisecond normalization. Timers use numeric IDs;
  Node's `Timeout` methods, intervals, and immediates are not supplied. Pending
  timer work is bounded by `arrayLength`, and all waits and callbacks share the
  command deadline, cancellation signal, output limit, and interpreter budget.
- Async VFS access supports `import { readFile, writeFile } from "fs"`,
  named, default, and namespace imports from `fs/promises` or `node:fs/promises`,
  `import fs from "fs"`, and `require("fs/promises")` or
  `require("node:fs/promises")`.
  `fs` and `node:fs` also support require, default, named, and namespace imports
  of `readFileSync(path, encoding)` (or `{ encoding }`) for text reads. It returns
  the text or throws the VFS error before the next guest statement; the host
  event loop remains asynchronous. An encoding is required for reads.
  `writeFileSync`, `appendFileSync`, `mkdirSync`, `readdirSync`, `statSync`,
  `lstatSync`, `existsSync`, `unlinkSync`, `rmSync`, `renameSync`, and
  `copyFileSync` operate on the same VFS. `unlinkSync` requires backend unlink
  support. `fs.promises`
  exposes the asynchronous helpers. `fs.readFile(path, encoding, callback)`
  also supports asynchronous text callbacks: success supplies `(null, text)` and
  failure supplies the VFS error. The command waits for callback reads and their
  nested timers; callbacks share timer admission limits, cancellation, and budgets.
  The existing Promise-returning `fs.readFile(path, encoding)` remains supported.
  All reads use the invocation's VFS, virtual
  cwd, cancellation signal, and interpreter value limits.
  The `stdio` and `command` SafeJS modules remain accessible.
- `require("./data.json")` loads UTF-8 JSON from the virtual filesystem and
  returns a guest value before the next statement. Relative paths use the entry
  file's directory, or virtual cwd for eval, print, and stdin source; absolute
  virtual paths are also supported. A UTF-8 BOM is accepted. Resolved paths share
  a guest cache within one invocation, preserving object identity and mutations;
  filesystem writes do not invalidate the cache. Missing files throw
  `MODULE_NOT_FOUND`; invalid JSON throws `SyntaxError` and is not cached.
  Reads and parsing retain cancellation and interpreter value limits.
- `require("./setup.cjs")` and `require("./setup.js")` execute virtual CommonJS
  modules using guest Script evaluation, with `exports`, `require`, `module`,
  `__filename`, `__dirname`, and `this === exports`. Nested relative dependencies
  resolve from the requiring module's directory. Preloads and the entry program
  share a cache, including partial exports during circular loads; failed loads
  are removed from the cache. BOMs and shebangs are accepted. Modules share the
  invocation's execution, output, deadline, and cancellation limits. Module reads
  share `maxSourceBytes` with the entry source, counting every uncached read.
  Package search, extension inference, ESM loading,
  and JSON imports are not supplied.
- `path` and `node:path` support `require`, default, named, and namespace imports.
  The POSIX helpers are `join`, `normalize`, `resolve`, `relative`, `basename`,
  `dirname`, `extname`, and `isAbsolute`, with `sep`, `delimiter`, and `posix`.
  Resolution uses the virtual cwd. Windows paths, `parse`, and `format` are not supplied.

SafeJS syntax and runtime semantics apply, with top-level `await`, bare-name
imports, and the explicit filesystem promise and path import names above.
`--input-type=module` and `--input-type=commonjs` are accepted; other synchronous fs,
native modules, package loading, `process.exit`, and the native Node
event loop are not supplied. Other `node:` and slash-containing import specifiers
remain rejected. Runtime hooks and filesystem adapters are trusted host code.

### SafeJS configuration

`nodeCommands({ runtime, limits?, replace? })` is opt-in and separate from
`agentCommands()`. `replace` defaults to `false`; duplicates fail unless set to
`true`. `createNodeCommand({ runtime, limits? })` returns one command definition;
`createNodeCommands({ runtime, limits?, replace? })` returns an array for custom
registries. All three execute the same runner.

The `SafeJsRuntime<Budget>` contract requires `run`, `createBudget`, `makeFsModule`,
and `declareHostOperation`. Optional `parseSourceModule(source, filename)` enables
syntax checking; it must parse all supplied source, throw on invalid syntax, and
never execute code or resolve imports. The public SafeJS parser checks its module
syntax subset, including strict module grammar; this is not full native Node
CommonJS syntax validation. Source byte limits and cancellation/deadline checks
still apply; the synchronous parser is trusted host work and is not preemptible
or charged to the interpreter execution-step budget. `run` receives injected `bindings` for the virtual
process and virtual JSON/builtin require helpers, guest modules, an `importSpecifiers`
allowlist for the filesystem promise and path names, a fresh budget, signal,
filename, and console sink. Use SafeJS's public factories as shown, or provide an
implementation that honors that contract, including
`declareHostOperation(operation, policy, { awaitResult: true })`: finish the
host operation and copy its result or throw its error at the guest call site,
without exposing a guest Promise. Virtual CommonJS modules and CommonJS input use
the interpreter's guest `eval` capability inside a wrapper. It never uses native
eval. SafeJS syntax and value limits still apply.

`--env-file PATH` and `--env-file-if-exists=PATH` load dotenv assignments from the
virtual filesystem. Exported shell variables take precedence; later files override
earlier files. Quoted values may span lines. Loading never changes the parent
shell or host environment, and `NODE_OPTIONS` remains an ordinary guest variable.
Environment-file bytes share the source/module byte allowance.

`--version`/`-v` reports the identity explicitly supplied as `runtime.node.version`;
without that metadata it returns a configuration diagnostic, never the host Node
version. `--completion-bash` emits Bash completion for frontend options and runtime
capabilities. An adapter may declare `runtime.node.options`, for example
`{ "--no-warnings": "boolean", "--max-old-space-size": "value" }`, only when it
implements those semantics. Admitted options are normalized and passed to `run`
as `options.nodeOptions`; adapters must apply them or fail execution. The stock
SafeJS hooks do not declare native V8, warning, buffer, or permission flags.
Undeclared flags remain refused. Runtime flags never replace command budgets or
authorize host filesystem access; a V8 heap limit is not a SafeJS memory or CPU
limit. `--` and script operands stop option parsing as usual.

All `limits` fields are optional and omitted by default: `maxSourceBytes`,
`maxInputBytes`, `maxOutputBytes`, `timeoutMs`, `maxSteps`, `maxCallDepth`,
`stringLength`, `arrayLength`, and `dataSize`. Supplying one field leaves the
others unlimited. Only explicit interpreter budgets reach the injected runtime.

Invalid options and execution parse failures return status 2; syntax-check failures return 1; guest failures return 1;
command/interpreter limits return 124. Successful programs return their virtual
exit code, initially 0. Parent cancellation follows the shell's rejection contract.
Shell limits still apply independently. Cancellation is cooperative and cannot
undo completed effects or stop uncooperative host work; budgets do not bound RSS.

## Explicit worker provider

The separate `nodeCommands({ provider, grants?, limits?, replace? })` API remains available
for hosts supplying a `NodeRuntimeProvider` for the restricted synchronous profile
below. Do not combine `provider`/`grants` with `runtime`. Provider `limits` use the
restricted profile fields, such as `sourceBytes`, `operations`, `outputBytes`,
`admissionMs`, `memoryBytes`, `steps`, and individual Worker heap/stack budgets.
Each is optional; an omitted field or explicit `Infinity` is unlimited. Transfer chunks remain 64 KiB
while total payloads, metadata, operations, and frame counts have no default cap.
`createNodeWorkerProvider`, exported by `@poe-platform/safe-bash/commands/node/host`,
requires a Node.js host. Its Worker transport and strict proxy checks remain isolated
from the browser/workerd command entry, which accepts an injected SafeJS runtime.
Both profiles use portable virtual POSIX paths and byte encodings.
The Worker provider accepts an explicitly authorized static engine adapter;
it never discovers or loads SafeJS automatically. Entry URLs and identity strings
are configuration, not byte authentication or host authorization. Guest code does
not receive native Worker/SAB/ports, host filesystem, or native process objects.

The profile is NP1-CJS-WRQ-L-SYNC-1: -e/--eval, primitive -p/--print, .cjs entry and noninteractive stdin source; finite process argv/env and synchronous text fs/JSON/POSIX path facades. .js, ESM/TLA, npm/npx, package search, local JavaScript require, buffers, asynchronous fs, process.exit, Promise constructor and native eval/Function/subprocess fallback are refused. Promise.race([]) is the qualified pending-job idiom, not proof that every guest job settles.

All seven grants default to false: sourceRead, dataRead, dataWrite, jsonModules, stdinRead, stdoutWrite, stderrWrite. Grants authorize the supplied VFS namespace; configure the filesystem's actual authority separately. Entry files require sourceRead; stdin source requires sourceRead plus stdinRead. Inline source is already supplied data. JSON modules require dataRead plus jsonModules and fresh canonical-path authorization on every require; aliases share a per-invocation guest cache, writes do not invalidate it. Paths remain virtual and pathname checks are not atomic backing-identity guarantees. Writes use checked w/wx VFS operations. Capability denial is distinct from a genuinely typed provider EROFS error.

Source/data decoding uses UTF-8 replacement. Exactly one leading BOM is stripped from source and JSON-module text, but not ordinary file text. Writes encode text as UTF-8. Only the declared finite text overloads are accepted; no Promise substitutes for readFileSync/writeFileSync. The source-admission/lowering and interpreted value checks are module-owned code requiring qualification with the chosen engine; bare public engine bytes alone do not establish containment.

The owner registers cleanup before acquisition. Provider prepare is inert. A start rejection is escaping execution, not an inferred profile error based on class, code or equality. An internal profile selection returns an explicit profileFailure completion. Caller reason wins, then escaping execution/control/sink, cleanup failure, then numeric status. Fatal failure aborts only invocation-private parent work before provider retirement; normal entry-return cutoff drains already admitted work. Parent FS errors retain their actual reference until postcopy delivery. Only genuine typed FS-operation errors may become selected own-data guest DTOs; stack/cause are never read or transported. Ordinary FS-shaped errors and sink/control failures remain raw.

Status0/1/2 means clean entry return / guest failure / private profile failure only after confirmed provider retirement and owned parent cleanup. Unknown acquisition/exit or failed cleanup is not clean. Raw command invocation preserves actual reasons; enclosing public Shell applies its existing error mapping. Bounded diagnostic publication is awaited, including publisher cleanup, and records undefined fault presence without replacing the primary reason. It may report diagnosis unavailable; it does not serialize arbitrary errors.

The command-owned logical memory ledger is unlimited unless `memoryBytes` is
configured. The reference transport uses a 197056-byte SAB for transfer chunks.
`admissionMs` optionally bounds admission and execution until the entry returns;
cleanup remains independently owned. Worker heap/stack fields are supplied only
when configured, and do not bound RSS. Providers receive only explicit caller budgets in `request.limits` and must
honor them; these checks do not preempt arbitrary host code or native allocations.

The reference owner closes admission at the actual entry-return marker after required output, wakes blocked sync transport on cancellation and confirms Worker exit. This lifetime-retirement profile can abandon guest continuations; it is not all-jobs-settled semantics. Node-local services and errors do not add fields to shared ShellLimits, Budget or AST contracts. No shared budget is reset.
