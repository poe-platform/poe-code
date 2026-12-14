# MCP Protocol JSON

Parse and serialize MCP JSON messages in Rust with explicit byte, nesting, and value limits. Preserve JavaScript UTF-16 strings, including lone surrogates, across the protocol boundary.

```mermaid
flowchart LR
    Input["JSON message bytes"] --> Work["Bounded parser"]
    Work --> Output["Protocol values"]
```

## What you can do

| Capability      | Behavior                                                                                           |
| --------------- | -------------------------------------------------------------------------------------------------- |
| JSON values     | Null, booleans, numbers, UTF-16 strings, arrays, and ordered objects                               |
| Duplicate keys  | The last value wins, preserving the first insertion position                                       |
| Unicode         | Strict UTF-8 input and lossless escaped UTF-16 code units                                          |
| Resource limits | Configurable bytes, container depth, and parsed value count                                        |
| Serialization   | Iterative traversal, escaped controls, and ECMAScript shortest number spelling                     |
| Wire formats    | Canonical base64 and strict absolute resource URI checks                                           |
| Protocol errors | `mcp-protocol-rust/errors` shares the `ToolError` constructor across native stdio and HTTP servers |

## Get started

```typescript
import { parseJson, parseJsonUtf8, canonicalizeJson, parseMessage } from "mcp-protocol-rust";

const value = parseJson('{"tools":[]}', { maxBytes: 1024 });
const decoded = parseJsonUtf8(Buffer.from('{"id":1}'));
const encoded = canonicalizeJson('{"id":1,"result":{}}');
const request = parseMessage('{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
```

```rust
use mcp_protocol_rust::json::{parse, stringify, Limits};

let message = parse(
    br#"{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}"#,
    Limits::default(),
).expect("valid MCP JSON");
let encoded = stringify(&message);
```

## Usage notes

The Rust `unicode::general_category` API and category ranges share Unicode 17.0 data
with the schema pattern engine and document readers. Regenerate the checked-in table
with `node scripts/generate-unicode.mjs UnicodeData.txt`; the data license ships as
`UNICODE-LICENSE.txt`.

Bytes, container depth, and value count are uncapped by default (`usize::MAX`
in Rust). Node callers can also pass `Infinity` to disable an individual budget;
finite limits must be nonnegative integers no greater than 4,294,967,295.
Parsing and serialization use iterative traversal. Array and object containers
count as values; object keys do not. Limits of zero reject the corresponding
resource use. JSON-value and metadata validation require finite numbers without
fixed depth or node caps.

`parse_utf16` also accepts JavaScript source strings containing raw unpaired
surrogates. Its byte limit counts UTF-8 widths, with three bytes per unpaired unit;
escaping those units internally does not consume extra input budget. Parse error
offsets refer to the normalized UTF-8 source.

This additive package is under development. MCP dispatch APIs and the native
platform artifacts are being added; existing MCP packages continue to operate
independently.
