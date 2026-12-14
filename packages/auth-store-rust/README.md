# Auth Store Rust

Keep login persistence out of native service integrations. This private Rust implementation gives each integration asynchronous get, set, and delete operations while the host selects a credential-storage backend.

Use it when a native client should reuse a saved credential across runs instead of asking for it every time. Desktop and injected portable storage follow the same consumer API; backend support and protection remain explicit.

```mermaid
flowchart LR
    Need["Credential obtained during login"] --> Work["Save through the selected host backend"]
    Work --> Result["Reuse or remove the credential in later runs"]
```

## What you can do

- AES-256-GCM encrypted files compatible with `auth-store`.
- Machine-bound scrypt keys, a bounded key cache, atomic writes and `0600` permissions.
- File and Keychain transaction locks shared by independent stores, with waiter cancellation and optional timeouts (unlimited by default or with `Infinity`).
- Credential path checks that refuse symbolic links, and optional errors for invalid encrypted documents.
- macOS Keychain commands and matching error diagnostics.
- Serialized legacy migration with rollback when mirrored mutations fail.
- Resolve the configured backend without constructing a store or reading credentials.
- Portable encrypted storage with a host-managed WebCrypto key and filesystem.

## Get started

```ts
import { createSecretStore } from "auth-store-rust";
const { store } = createSecretStore({
  backend: "file",
  fileStore: { salt: "my-app:credentials:v1" }
});
await store.set("my-secret");
const secret = await store.get();
```

```ts
import { SafeFsSecretStore } from "auth-store-rust/portable";
const store = new SafeFsSecretStore({ fs, filePath: "/credentials/secret.enc", key });
await store.set("my-secret");
```

## Usage notes

Credential storage with reusable Rust policy, native Node bindings and a portable
WebAssembly entry point. This private additive package uses the existing safe-fs
error and native `FuseFileSystem` contracts.

Rust owns document validation, credential and lock path admission, lock timeout
and owner validation, claim ticket validation, ticket ordering, cleanup ownership,
wait delays, Keychain command/result policy, backend selection and migration/rollback
plans. Node supplies filesystem, process, cancellation, JSON and platform cryptography
operations and preserves original error objects. `fileStore.fs` and
`keychainStore.lock.fs` borrow native filesystems owned by the caller. Without an
injected filesystem, each operation opens and drains its own host filesystem; a
lock keeps it alive until the transaction and claim cleanup finish.
