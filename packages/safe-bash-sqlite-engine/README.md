# SQLite on caller-owned storage

Query and update a SQLite database where your application's virtual files already live, including Node and Cloudflare Workers. This engine connects SQLite to caller-owned storage, so database workflows do not require moving the file to a host filesystem first.

Read and transaction helpers work on private snapshots. Before publishing an update, they check that the original database and sidecars still match, helping a caller detect intervening changes instead of overwriting them with an older snapshot.

```mermaid
flowchart LR
    A["Database and sidecars"]
    B["Private snapshot and SQLite operation"]
    C["Read results or atomic publication"]
    A --> B --> C
```

| Need                        | API                                |
| --------------------------- | ---------------------------------- |
| Bring your own VFS          | `createSqliteRuntime`, `FacadeVFS` |
| Bridge SafeFS handles       | `createSqliteVfs` from `/safe-fs`  |
| Commit a transaction        | `transactSqlite` from `/storage`   |
| Query a stable snapshot     | `withSqliteReadSession`            |
| Stream staged result fields | `withSqliteQueryRecords`           |

## Use it

Internal consumers provide the filesystem and budgets explicitly:

```ts
import { transactSqlite } from "safe-bash-sqlite-engine/storage";

const receipt = await transactSqlite(
  {
    fs,
    path: "/collections.db",
    signal,
    maxFileBytes: 1024 * 1024 * 1024,
    maxIndexBytes: 16 * 1024 * 1024,
    maxOpenFiles: 16
  },
  async (session) => {
    await session.execute("CREATE TABLE IF NOT EXISTS collections(name TEXT UNIQUE)");
  }
);
```

Here `fs` is a caller-owned SafeFS backend and `signal` controls cancellation. For shell access, use [sqlite3](../safe-bash-command-sqlite3/README.md).

## Behavior and limits

The runtime provides SQLite 3.53.0 through wa-sqlite, including RTree virtual tables for spatial indexes and SQLite math functions such as `sqrt`, `power`, and `pi`. Math domain errors return SQL `NULL`. Direct VFS users must exclusively own their directory, close native connections before disposing callbacks, and supply positioned reads/writes, resizing, and fsync. Transaction receipts separate committed results from cleanup errors: do not repeat a committed write because cleanup failed. Staged query fields bound JavaScript transfers and result storage, not arbitrary native expression memory. Close retained resources when their callbacks or sessions end.

See [the storage API](src/storage.ts) and [SafeFS](../safe-fs/README.md).
