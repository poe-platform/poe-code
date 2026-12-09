# Libraries for safe-bash Node

Choose the packages available to your scripts. Scripts use ordinary npm names:

```js
import { PDFDocument } from 'pdf-lib';
import { Document, Packer } from 'docx';
import fs from 'node:fs';

const pdf = await PDFDocument.create();
pdf.addPage();
fs.writeFileSync('/report.pdf', await pdf.save());
```

Select libraries once in the application that creates the shell:

```ts
import { nodeCommands } from '@poe-platform/safe-bash/commands/node/quickjs';
import { pdfLib, docx } from '@poe-platform/safe-bash-node-libraries';

shell.use(nodeCommands({ libraries: [pdfLib, docx], replace: true }));
await shell.exec('node /report.mjs');
```

The companion package contains prepared JavaScript bundles. Scripts do not run
`npm install`, download packages, or access host modules. Unselected package names
fail with `MODULE_NOT_FOUND`. Each script invocation gets fresh library instances
inside QuickJS-NG, sharing safe-bash's virtual filesystem and command registry.

| Selection | Script imports | Supported workflows |
| --- | --- | --- |
| `pdfLib` | `pdf-lib` | Create, load and edit PDFs |
| `pdfjs` | `pdfjs-dist` | Parse PDF bytes, page information and text extraction |
| `docx` | `docx` | Generate Word documents |
| `pptxgenjs` | `pptxgenjs` | Generate slides with virtual image files |
| `jszip` | `jszip` | Read, edit and write ZIP archives |
| `react` | `react` | React elements and context |
| `reactDom` | `react-dom/server`, `react` | Render elements to static markup |
| `reactIcons` | `react-icons`, catalog subpaths, `react` | All bundled icon catalogs |

Use `libraries: baseline` to select all of these; `baseline` is exported by this
package. Dependencies such as React and the PDF.js worker are included with their
selection. Shared dependencies keep the same instance within one invocation.

For a single icon catalog, import its selection directly:

```ts
import fontAwesome from '@poe-platform/safe-bash-node-libraries/react-icons/fa';
import reactDom from '@poe-platform/safe-bash-node-libraries/react-dom/server';

shell.use(nodeCommands({ libraries: [fontAwesome, reactDom], replace: true }));
// Scripts use: import { FaCheck } from 'react-icons/fa';
```

Application bundlers can omit unselected payloads. Individual selections are also
available through subpaths such as `/pdf-lib`, `/docx` and `/pdfjs-dist`.

PDF.js canvas rendering and external font/WASM assets, ReactDOM streaming/DOM
rendering, and native Sharp are not supported. SVG icons can be converted using
the shell's `rsvg-convert` command. All libraries remain subject to the Node
command's configured memory, source, file, output, operation and time limits.
