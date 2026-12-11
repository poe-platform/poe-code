# JavaScript in safe-bash

Run JavaScript with the same files, pipes and commands as your safe-bash shell.
The runtime uses QuickJS-NG and supports CommonJS, ES modules, async code and streams.

## Usage

```ts
import { Shell, createMemoryFuseFileSystem, standardCommands } from '@poe-platform/safe-bash';
import { nodeCommands } from '@poe-platform/safe-bash/commands/node';
import { pdfLib, docx } from '@poe-platform/safe-bash-node-libraries';

const shell = new Shell({ fs: createMemoryFuseFileSystem() })
  .use(standardCommands())
  .use(nodeCommands({ libraries: [pdfLib, docx], replace: true }));
```

Scripts use normal imports:

```js
import { PDFDocument } from 'pdf-lib';
import fs from 'node:fs';

const pdf = await PDFDocument.create();
pdf.addPage();
fs.writeFileSync('/report.pdf', await pdf.save());
```

Run a script with `shell.exec('node /report.mjs')`. Files stay in the shell's
filesystem, and `child_process.execSync` and `execFileSync` call registered shell commands.

## Bundled packages

Choose packages when setting up the shell. Scripts do not install dependencies.

| Package | Purpose |
| --- | --- |
| `pdf-lib` | Create and edit PDFs |
| `pdfjs-dist` | Read PDFs and extract text |
| `docx` | Create and edit Word documents |
| `pptxgenjs` | Create PowerPoint slides and charts |
| `jszip` | Read and write ZIP archives |
| `react` | Build UI and document components |
| `react-dom` | Render React to HTML and SVG |
| `react-icons` | SVG icon collections |

Import `baseline` to include the full set with `libraries: baseline`, or select
individual libraries and icon catalogs. See [library selection](../safe-bash-node-libraries/README.md).

## Other tested packages

These need separate bundles; they are not included above. The listed uses have
been tested, but some packages require specific versions, assets or browser builds.

| Package | Purpose |
| --- | --- |
| `exceljs` | Read and write Excel workbooks |
| `@e965/xlsx` | Read and write spreadsheets |
| `pdfkit` | Generate PDFs |
| `pdfmake` | Create PDF reports |
| `mammoth` | Convert Word documents to HTML |
| `echarts` | Draw charts as SVG |
| `pngjs` | Read and write PNG images |
| `jpeg-js` | Read and write JPEG images |
| `jimp` | Resize, crop and edit images |
| `archiver` | Create ZIP archives |
| `unzipper` | Extract ZIP archives |
| `yazl` | Write ZIP archives |
| `yauzl` | Read ZIP archives |
| `fast-glob` | Find files by pattern |
| `@fast-csv/parse` | Read CSV data |
| `@fast-csv/format` | Write CSV data |
| `ajv` | Validate JSON against schemas |
| `mathjs` | Math, matrices and unit conversions |
| `typescript` | Check and compile TypeScript |
| `@babel/standalone` | Compile JavaScript, TypeScript and JSX |
| `cheerio` | Query and edit HTML |
| `handlebars` | Render text and HTML templates |
| `@xmldom/xmldom` | Read and edit XML |
| `sass` | Compile Sass to CSS |
| `less` | Compile Less to CSS |
| `postcss` | Transform CSS |
| `protobufjs` | Protocol Buffers serialization |
| `avsc` | Avro serialization |
| `apache-arrow` | Columnar data processing |
| `bson` | BSON serialization |
| `cbor` | CBOR serialization |
| `cbor-x` | CBOR serialization |
| `msgpackr` | MessagePack serialization |
| `uuid` | Generate UUIDs |
| `nanoid` | Generate short random IDs |

## Limits

This implements a subset of Node.js. Native addons, guest WebAssembly and direct
network requests are unavailable. Sharp and React PDF are not supported.
PDF.js supports reading PDFs, but not canvas rendering. ReactDOM supports server
rendering, but not browser DOM APIs or `renderToPipeableStream`.

Use browser builds for PNGJS, Jimp and Cheerio. The tested TypeScript compiler is
5.9.3; TypeScript 7's native compiler is unsupported. PDFKit and PDF.js may need
font assets in the virtual filesystem. For PowerPoint icons, use `rsvg-convert`
to convert SVG to PNG before adding the image to a slide.

Configure execution limits through `nodeCommands({ limits })`:

| Option | Default |
| --- | --- |
| `memoryBytes` | 64 MiB |
| `sourceBytes` | 16 MiB |
| `fileBytes` | 4 MiB |
| `outputBytes` | 1 MiB |
| `operations` | 1,000 |
| `timeoutMs` | No deadline |
| `cpuTimeMs` | No active execution limit |

Set `timeoutMs` to a positive integer to opt into a wall-clock deadline, including
filesystem waits. Set `cpuTimeMs` to a positive integer to limit cumulative active
execution time. Its monotonic clock starts with guest compilation/bootstrap and
pauses while the guest is suspended in trusted host calls or module loading.
It resumes with the remaining budget; repeated reads cannot reset it. Guest
timers and job queues still count. This measures elapsed active time, not OS CPU
usage. For example, allow 30 seconds of active execution and two hours overall
for a filesystem that may wait for remote rate limits:

```ts
nodeCommands({ limits: { cpuTimeMs: 30_000, timeoutMs: 7_200_000, operations: 1_000 } });
```

Neither limit changes the memory, output or operation caps. Caller cancellation
and the wall-clock deadline remain active during host waits. Caller cancellation
still applies when no timeout is set. Hash and HMAC byte updates
transfer at most 64 KiB at a time, check the owning shell budget between chunks,
and yield to host cancellation callbacks every 1 MiB. Each `update()` uses one
operation regardless of its byte length. These are cooperative boundaries: guest
allocation, string encoding, HMAC key conversion and other synchronous operations
can still delay cancellation.
Larger documents may need higher limits. Each invocation gets fresh JavaScript
state; files persist in the shell's filesystem.

## Custom runtimes

Pass `{ runtime }` to use the [SafeJS adapter](src/commands/node/safejs.ts), or
`{ provider }` to use a [Node runtime provider](src/commands/node/types.ts).
These adapters have their own capabilities and limits. Source maps currently
require the SafeJS adapter.
