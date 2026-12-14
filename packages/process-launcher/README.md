# Process Launcher

Keep a managed command discoverable after the request that launched it has finished. Process Launcher records lifecycle state and exposes start, inspect, restart, and stop operations while your host supplies the supervisor and execution environment.

Use it for a long-running service or background task that users need to manage by identity. The saved state connects later status and stop requests to the managed process instead of leaving that coordination to each caller.

```mermaid
flowchart LR
    Need["User starts a managed service or task"] --> Work["Supervisor runs it and<br/>lifecycle state is saved"]
    Work --> Result["Later requests inspect,<br/>restart, or stop the same<br/>process"]
```

## Usage

```ts
import { startManagedProcess, stopManagedProcess } from "@poe-code/process-launcher";

// The host supplies a launcher for the supervisor process and returns its PID.
declare const spawnDaemon: (id: string) => Promise<number | null>;

const record = await startManagedProcess({
  baseDir: ".poe-code/processes",
  spawnDaemon,
  spec: { id: "dev-server", command: "npm", args: ["run", "dev"], restart: "on-failure" }
});
console.log(record.state?.status);
await stopManagedProcess({ baseDir: ".poe-code/processes", id: "dev-server" });
```

## API

- `startManagedProcess`, `stopManagedProcess`, `restartManagedProcess`, and `runManagedProcess` manage persisted processes.
- `listManagedProcesses` and `removeManagedProcess` inspect or remove records.
- `readManagedLogs` and `followManagedLogs` read retained logs; following emits the bounded initial window before appended output.
- `createSupervisor`, `createStateStore`, `createLogWriter`, and `waitForReady` expose lower-level supervision, storage, logging, and readiness helpers.

## Configuration

`ProcessSpec` contains `id`, `command`, optional `args`, `cwd`, and `env`, plus a `restart` policy (`never`, `on-failure`, or `always`). Optional restart settings are `maxRestarts`, `backoffMs`, and `maxBackoffMs`. `readyCheck` accepts a log pattern or TCP port/host/timeout; `logRetainCount` controls retained logs.

Managed API options include `baseDir`, an optional native `FuseFileSystem`, and per-operation polling/startup/stop timeouts. Starting requires the host's `spawnDaemon` callback. Stopping supports `force`, process signaling, and runtime-artifact cleanup callbacks. Consult the exported option types for each operation's accepted callbacks. Injected filesystems remain caller-owned; omitted filesystems use host access that closes when each operation finishes. Relative paths resolve from the host working directory. State and metadata writes use exclusive temporary files; failed writes clean up their own creation when the provider supports owned cleanup. A host provider without that capability can leave a temporary file after failure.

At the supervisor layer, `startSettleMs` defaults to `250`; `0` disables the survival check. Processes without a readiness check must survive that window before being reported as running. Process ids, non-blank commands, readiness ports, restart counts, durations, and persisted record shapes are validated.
