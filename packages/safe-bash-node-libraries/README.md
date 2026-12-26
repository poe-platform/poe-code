# Document libraries for virtual Node scripts

Let an agent create documents with familiar JavaScript libraries inside its existing virtual workspace. These prepared bundles give Safe Bash's Node scripts PDF, Word, presentation, ZIP, and React capabilities through ordinary imports in QuickJS-NG.

Your application selects the bundles before execution. Scripts can use those libraries without running a package installer for each task, and generated files can stay alongside the task's inputs.

```mermaid
flowchart LR
    A["Host-selected library bundles"]
    B["Virtual Node script"]
    C["Documents and files in SafeFS"]
    A --> B --> C
```

| Host selection      | Script import                      | Use                         |
| ------------------- | ---------------------------------- | --------------------------- |
| `pdfLib`            | `pdf-lib`                          | Create and edit PDFs        |
| `pdfjs`             | `pdfjs-dist`                       | Read, extract text, and render pages |
| `docx`              | `docx`                             | Generate Word documents     |
| `pptxgenjs`         | `pptxgenjs`                        | Create presentations        |
| `jszip`             | `jszip`                            | Read and write ZIP files    |
| `react`, `reactDom` | `react`, `react-dom/server`        | Render markup               |
| `reactIcons`        | `react-icons` and catalog subpaths | Use bundled icon catalogs   |

## Use it

Select libraries when configuring your shell:

```ts
import { nodeCommands } from "@poe-platform/safe-bash/commands/node/quickjs";
import { pdfLib } from "@poe-platform/safe-bash-node-libraries";

shell.use(nodeCommands({ libraries: [pdfLib], replace: true }));
await shell.exec("node /report.mjs");
```

On Bun 1.4.2, launch the application with `BUN_JSC_useOMGJIT=false bun app.ts` when using this QuickJS plugin repeatedly. See the [Bun host profile](../safe-bash-command-node/README.md#quickjs-in-a-bun-host) for startup requirements, first-call cost, and loop/ZIP qualification.

Store this script at `/report.mjs` in the virtual filesystem:

```js
import { PDFDocument } from "pdf-lib";
import fs from "node:fs";

const pdf = await PDFDocument.create();
pdf.addPage();
fs.writeFileSync("/report.pdf", await pdf.save());
```

Use `libraries: baseline` to select all bundles. Individual subpaths such as `/pdf-lib` or `/react-icons/fa` let bundlers omit unused payloads.

PDF.js standard fonts and binary CMaps are available as ready virtual-file bytes from the optional asset subpath. Copy the files you need into your SafeFS instance; no separate PDF.js installation or host file reads are required:

```ts
import assets from "@poe-platform/safe-bash-node-libraries/pdfjs-dist/assets";
import { mkdirFusePath, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";

for (const folder of ["standard_fonts", "cmaps"]) {
  await mkdirFusePath(fs, `/pdfjs/${folder}`, { recursive: true });
}
for (const [path, bytes] of Object.entries(assets)) {
  await writeFuseFile(fs, `/pdfjs/${path}`, bytes);
}
```

In the virtual script, pass `standardFontDataUrl: "/pdfjs/standard_fonts/"`, `cMapUrl: "/pdfjs/cmaps/"`, and `cMapPacked: true` to `getDocument`. The asset export contains only font and CMap bytes and stays out of ordinary library imports. PDF.js reads these files through the same virtual filesystem and file limits as other script input.

Render a page to a PNG in the virtual filesystem using the selected `pdfjs` bundle:

```js
import { getDocument } from "pdfjs-dist";
import { encodePNGToStream } from "pdfjs-dist/canvas";
import fs from "node:fs";

const task = getDocument({
  url: "/report.pdf",
  standardFontDataUrl: "/pdfjs/standard_fonts/",
  useWasm: false,
});
try {
  const document = await task.promise;
  const page = await document.getPage(1);
  const viewport = page.getViewport({ scale: 1 });
  const { canvas, context } = document.canvasFactory.create(
    Math.ceil(viewport.width), Math.ceil(viewport.height),
  );
  await page.render({ canvasContext: context, viewport }).promise;
  await encodePNGToStream(canvas, fs.createWriteStream("/page.png"));
} finally {
  await task.destroy();
}
```

The JavaScript canvas renders text outlines, paths, and decoded images without a native addon. It uses PureImage's rasterizer; dashed strokes are rejected, and browser canvas filters are unavailable. Supply the fonts and CMaps needed by the document as shown above. Guest WebAssembly remains unavailable; use `useWasm: false` for this rendering path.

## Behavior and limits

Scripts do not install packages or load host modules. Unselected names fail with `MODULE_NOT_FOUND`, and every invocation gets fresh library instances. The Node command’s memory, source, file, output, operation, and time limits still apply. React server rendering supports `renderToPipeableStream` for Node writable streams and `renderToReadableStream` for Web Streams. browser React DOM rendering, and native Sharp are unsupported. Select the optional PDF.js assets above when fonts or CMaps are needed. React uses production builds; compile JSX for production.

See [the Node command](../safe-bash-command-node/README.md) for runtime setup.
