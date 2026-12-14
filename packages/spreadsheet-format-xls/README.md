# XLS Spreadsheets

Keep legacy Excel files usable in the same workflow as newer spreadsheets. The XLS module reads and writes supported binary workbooks through Spreadsheet Engine, so existing workbook edits and conversions can apply to `.xls` input too.

Use it when customers or older systems still exchange XLS files. Register it with your other required formats and keep the legacy byte handling out of the application's transformation logic.

```mermaid
flowchart LR
    Need["Legacy XLS file still used by a workflow"] --> Work["Apply shared workbook reading and editing"]
    Work --> Result["Save XLS or convert to the<br/>selected destination"]
```

## Get started

```ts
import { createEngine } from "poe-code/ssconvert/core";
import { xlsFormat } from "poe-code/ssconvert/formats/xls";

const engine = createEngine({ formats: [xlsFormat] });
try {
  console.log(engine.listServices("read"));
  console.log(engine.listServices("write"));
} finally {
  await engine.dispose();
}
```

## Usage notes

Add XLS reading and writing to a spreadsheet engine without installing
other file-format implementations. The module uses the shared spreadsheet AST
and explicit resource, cancellation and host-capability contracts.
