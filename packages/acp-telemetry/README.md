# ACP Telemetry

Find the slow tool call, expensive turn, or missing step behind an agent's result. ACP Telemetry turns an agent's event stream into related spans with messages, timing, and usage, so you can investigate a run in your existing tracing tools.

Use it when a final answer and exit code do not explain what happened. Export a backend-neutral trace or connect an OpenTelemetry-compatible tracer without teaching each backend the ACP event format.

```mermaid
flowchart LR
    Need["A run you need to explain"] --> Work["Connect turns, tools, timing, and usage"]
    Work --> Result["Investigate the run in your tracing backend"]
```

## Capabilities

- `acpToTrace(ctx)` converts an `@poe-code/agent-spawn` ACP spawn context into an `AcpTrace`.
- `createTraceSinkMiddleware(sink)` delivers each completed trace to a backend-neutral consumer.
- `emitToOtel(trace, tracer)` writes the trace as OpenTelemetry-style spans and attributes.
- `redact(value)` removes sensitive prompt, tool, and metadata fields before emission.
- Types: `AcpTrace`, `AcpTraceSpan`, `OtelSpanLike`, `OtelTracerLike`.

## Trace shape

`acpToTrace` creates one root `agent:<agent>:<model>` span with redacted prompt input, accumulated assistant output, token/cost/duration metrics when present, session/thread metadata, and one child span per ACP tool call. Tool child spans include redacted inputs, assembled tool outputs, tool call metadata, and start/end timestamps when the ACP event metadata includes them.

```ts
import { acpToTrace, emitToOtel } from "@poe-code/acp-telemetry";

const trace = acpToTrace(spawnContext);
emitToOtel(trace, tracer);
```

## Emitters

OpenTelemetry emission expects a tracer-like object with `startSpan`. Agent spans set `gen_ai.system`, request model, agent name, token usage, and Poe Code session/thread attributes. Tool spans set tool name and tool-call id attributes. Non-primitive inputs and outputs are serialized as JSON attributes.
