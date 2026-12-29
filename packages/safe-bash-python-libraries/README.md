# Python libraries for document workflows

Give Python document scripts their dependencies before the task starts. These wheel bundles support Word, spreadsheet, PDF, and image workflows through ordinary imports, avoiding a network install inside each run.

Use them with the supported Pyodide worker when an agent needs document libraries in its virtual workspace. The default bundled CPython WASI interpreter cannot load these wheels; the runtime choice matters as much as the selected bundle.

```mermaid
flowchart LR
    Selection["Selected wheel bundles"] --> Worker["Configured Pyodide worker"]
    Script["Python script and virtual files"] --> Worker
    Worker --> Output["Documents and images"]
```

| Selection          | Version | Use                                |
| ------------------ | ------- | ---------------------------------- |
| `pythonDocx`       | 1.2.0   | Read and write Word documents      |
| `openpyxl`         | 3.1.5   | Read and write Excel workbooks     |
| `xlsxwriter`       | 3.2.9   | Generate Excel workbooks           |
| `pypdf`            | 6.18.1  | Read and edit PDFs                 |
| `fpdf2`            | 2.8.8   | Generate PDFs                      |
| `pillow`           | 12.2.0  | Read and write images              |
| `lxml`             | 6.0.2   | Parse and create XML               |
| `fonttools`        | 4.65.0  | Work with font tables              |
| `defusedxml`       | 0.7.1   | Parse XML with restricted entities |
| `etXmlfile`        | 2.0.0   | Excel XML dependency               |
| `typingExtensions` | 4.16.0  | Typing compatibility dependency    |
| `msoffcryptoTool`   | 6.1.0   | Decrypt and encrypt Office files   |

## Select the libraries your script needs

```ts
import { pythonCommands } from "@poe-platform/safe-bash/commands/python";
import { pythonDocx, openpyxl, fpdf2 } from "@poe-platform/safe-bash-python-libraries";

// createWorker supplies your configured Pyodide worker; shell owns the files.
shell.use(pythonCommands({ createWorker, libraries: [pythonDocx, openpyxl, fpdf2] }));
await shell.exec("python /report.py");
```

Supply a Pyodide **314.0.6** worker or compatible executor through the Python command's runtime configuration. This package contains wheels, not an interpreter. The default minimal WASI Python command does not support these wheels.

`libraries: baseline` selects all packages. Selections include their runtime dependencies and share loaders. Individual default exports such as `/python-docx` and `/openpyxl` let bundlers omit unused payloads. Optional extras, fonts, and other data files are not included.

## Deflate TIFF images

The `pillow` selection includes a rebuilt Pillow 12.2.0 wheel with libtiff's
Deflate encoder and decoder enabled. Both `compression="tiff_adobe_deflate"`
and its `"tiff_deflate"` alias preserve the requested compression, including
multipage L, RGB, and RGBA TIFFs. Raw, PackBits, and LZW remain supported.
The selection API and offline loading are unchanged. See the
[native asset recipes and provenance](https://github.com/poe-platform/poe-code/blob/main/packages/safe-bash-python-libraries/vendor/README.md) for rebuilding details.

## Password-encrypted Excel files

Select `msoffcryptoTool` (or the default export from `/msoffcrypto-tool`) with the existing Python command. Its loaders include the exact `msoffcrypto-tool`, `olefile`, `cryptography`, `cffi`, `pycparser`, and `six` wheels. The cryptography and CFFI wheels match Pyodide **314.0.6**; bundle the loaders with your worker assets. No pip installation, host Python, or runtime wheel downloads are needed.

```ts
import { pythonCommands } from "@poe-platform/safe-bash/commands/python";
import msoffcryptoTool from "@poe-platform/safe-bash-python-libraries/msoffcrypto-tool";

shell.use(pythonCommands({ createWorker, libraries: [msoffcryptoTool] }));
await shell.exec("python /edit-encrypted.py");
```

The qualified route is ECMA-376 Agile AES-256/SHA-512, including password verification and payload integrity. Use the library API to enable both checks; the upstream `python -m msoffcrypto` CLI does not enable integrity verification. Reject other encryption variants when using this route.

```python
from io import BytesIO
from pathlib import Path
from msoffcrypto import OfficeFile

# password is supplied by the caller; keep it out of command arguments and logs.
office = OfficeFile(BytesIO(Path('/source.xlsx').read_bytes()))
if office.type != 'agile':
    raise ValueError('Expected ECMA-376 Agile encryption')
office.load_key(password=password, verify_password=True)
plain = BytesIO()
office.decrypt(plain, verify_integrity=True)

# Edit the needed ZIP/XML parts without rebuilding the workbook model.
# edited_ooxml is the complete OOXML ZIP byte string produced by that edit.
encrypted = BytesIO()
OfficeFile(BytesIO(edited_ooxml)).encrypt(password, encrypted)
Path('/output.xlsx').write_bytes(encrypted.getvalue())
```

Encryption preserves the supplied OOXML package bytes; it does not reconstruct sheets, formulas, styles, or unrelated parts. The output is an encrypted Office compound container, not worksheet protection. Keep intermediate results in memory and publish output only after the operation succeeds. This route works with Python command **0.0.56** and later compatible versions; the library selection is a consumer build-time asset, independent of Safe Bash's bundled command pin.

## Loading and limits

`maxLibraryBytes` defaults to 32 MiB of wheel data. Conflicting selections fail before execution. Wheels load into each interpreter's private bootstrap filesystem, so caller files are not used as an installation cache. Native wheels must match the pinned Pyodide ABI; missing native dependencies fail without a network fallback. Avoid provisioning a second version of a bundled distribution.

Pinned wheels are verified with SHA-256 during package build. Their filenames and identity metadata must match the catalog, and required dependency versions must satisfy the wheels' dependency constraints. Upstream notices are retained in `dist/LICENSES.txt`. Runtime permissions and filesystem capabilities belong to the configured executor.

See [Python](../safe-bash-command-python/README.md) for runtime setup. [Node libraries](../safe-bash-node-libraries/README.md) and [Ruby libraries](../safe-bash-ruby-libraries/README.md) use the same selection pattern with their own runtime artifacts.
