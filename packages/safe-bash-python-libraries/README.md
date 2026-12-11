# Libraries for Safe Bash Python

Create documents and images using Python packages bundled with your application.
Scripts use normal imports; no package download or installation command is needed.

```ts
import { pythonCommands } from '@poe-platform/safe-bash/commands/python';
import { pythonDocx, openpyxl, fpdf2 } from '@poe-platform/safe-bash-python-libraries';

shell.use(pythonCommands({ createWorker, libraries: [pythonDocx, openpyxl, fpdf2] }));
await shell.exec('python /report.py');
```

Supply a Pyodide **314.0.6** worker or compatible executor using the Python
command's existing runtime configuration. Runtime assets are configured separately;
this package contains wheels, not the interpreter. The default minimal Python
command does not support these wheels.

| Selection | Version | Use |
| --- | --- | --- |
| `pythonDocx` | 1.2.0 | Read and write Word documents |
| `openpyxl` | 3.1.5 | Read and write Excel workbooks |
| `xlsxwriter` | 3.2.9 | Generate Excel workbooks |
| `pypdf` | 6.18.1 | Read and edit PDFs |
| `fpdf2` | 2.8.8 | Generate PDFs |
| `pillow` | 12.2.0 | Read and write images |
| `lxml` | 6.0.2 | Parse and create XML |
| `fonttools` | 4.65.0 | Work with font tables |
| `defusedxml` | 0.7.1 | Parse XML with restricted entities |
| `etXmlfile` | 2.0.0 | Excel XML dependency |
| `typingExtensions` | 4.16.0 | Typing compatibility dependency |

Use `libraries: baseline` to select all packages. Selections include their runtime
dependencies with shared loaders. Default exports are available at distribution
subpaths, for example `/python-docx` and `/openpyxl`. Bundlers can omit unselected
wheel payloads. Optional extras, fonts and other data files are not included.

Ruby, Python and Node companion bundles all use `libraries: [selection, ...]`
and export `baseline`; each carries the artifacts its own interpreter needs.
Python's `maxLibraryBytes` defaults to 32 MiB of wheel data. Conflicting selections
fail before execution. Wheels are installed into each interpreter's private
bootstrap filesystem, so callers' files are not used as an installation cache.
Native wheels must match the pinned Pyodide ABI; missing bundled native dependencies
fail without a network fallback. Existing explicit provisioning remains available
for other packages; avoid installing a second version of a bundled distribution.

Pinned wheels are verified with SHA-256 during package build and include upstream
license notices in `dist/LICENSES.txt`. PDF, XLSX, DOCX and PNG roundtrips are tested
through the Node Python worker. Runtime security and filesystem capabilities remain
those of the configured Python executor.
