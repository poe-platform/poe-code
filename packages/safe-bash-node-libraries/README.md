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
| `pdfjs`             | `pdfjs-dist`                       | Read pages and extract text |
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

Store this script at `/report.mjs` in the virtual filesystem:

```js
import { PDFDocument } from "pdf-lib";
import fs from "node:fs";

const pdf = await PDFDocument.create();
pdf.addPage();
fs.writeFileSync("/report.pdf", await pdf.save());
```

Use `libraries: baseline` to select all bundles. Individual subpaths such as `/pdf-lib` or `/react-icons/fa` let bundlers omit unused payloads.

## Behavior and limits

Scripts do not install packages or load host modules. Unselected names fail with `MODULE_NOT_FOUND`, and every invocation gets fresh library instances. The Node command’s memory, source, file, output, operation, and time limits still apply. PDF.js canvas/guest-Wasm rendering, React DOM rendering, Node `renderToPipeableStream`, and native Sharp are unsupported. Supply PDF.js fonts and CMaps as virtual files when needed. React uses production builds; compile JSX for production.

See [the Node command](../safe-bash-command-node/README.md) for runtime setup.
