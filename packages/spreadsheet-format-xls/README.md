# XLS Spreadsheets

Read and write legacy Excel workbooks through the shared spreadsheet engine. Add XLS support explicitly alongside the other formats your application needs.

```mermaid
flowchart LR
    Input["XLS document"] --> Work["Spreadsheet model"]
    Work --> Output["Edited XLS or selected format"]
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
