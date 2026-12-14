# Stdio MCP Test Server Rust

Check a native MCP connection with answers that are known in advance. This private fixture exposes a Caesar cipher and a fixed word-of-the-day response through its embedded Rust protocol server.

Use it to separate a transport or argument problem from the behavior of a real tool. The same small requests can verify discovery, optional parameters, and returned text blocks without outside services.

```mermaid
flowchart LR
    Need["Client connection or argument<br/>handling to check"] --> Work["Call deterministic native fixture tools"]
    Work --> Result["Compare returned content with a known answer"]
```

## What you can do

| Fixture              | Tool                                                       | Output                                         |
| -------------------- | ---------------------------------------------------------- | ---------------------------------------------- |
| `encrypt`            | `caesar_cipher_encrypt` (`text`, optional integer `shift`) | `hello` → `khoor` with default shift 3         |
| `word-of-the-day`    | `word_of_the_day`                                          | `Bumfuzzle - to confuse or fluster someone`    |
| `createTestServer()` | Both tools                                                 | Text content blocks with deterministic results |

## Get started

```sh
tiny-stdio-mcp-test-server-rust serve encrypt
tiny-stdio-mcp-test-server-rust serve word-of-the-day
```

```ts
import { createTestServer, caesarEncrypt } from "tiny-stdio-mcp-test-server-rust";

console.log(caesarEncrypt("hello", 3)); // khoor
const server = createTestServer(); // Both tools
await server.listen();
```

## Usage notes

Test your MCP client with predictable text responses, a native Rust protocol core
and zero npm runtime dependencies. This private additive package embeds its server
and provides the same fixtures as `tiny-stdio-mcp-test-server`.
