# Toolcraft Design Rust

Keep a native-backed CLI's prompts, progress, and output visually consistent. This private design package supplies shared terminal layout, themed text, tables, Markdown, dashboards, and explorers through native bindings.

Use it when several commands should feel like parts of one application rather than separate terminal scripts. Shared cancellation and output-writer contracts also let host interfaces embed the supported components without reimplementing their interaction rules.

```mermaid
flowchart LR
    Need["Several commands need a coherent interface"] --> Work["Use shared themes, layouts,<br/>and interaction components"]
    Work --> Result["Users recognize status,<br/>choices, and results across<br/>commands"]
```

## What you can do

| Use case                     | Components                                                   |
| ---------------------------- | ------------------------------------------------------------ |
| Consistent colors and labels | `configureTheme`, `getTheme`, `text`, `color`                |
| Ask for input                | `select`, `multiselect`, `promptText`, `confirm`, `password` |
| Show work in progress        | `spinner`, `withSpinner`, dashboards                         |
| Display rich content         | Markdown, tables, notes, and code renderers                  |
| Present agent activity       | ACP event and plan rendering                                 |

## Get started

```ts
import { color, text, getTheme, configureTheme } from "toolcraft-design-rust";

configureTheme({ brand: "blue", label: "Acme" });
console.log(getTheme().intro("Agent ready"));
console.log(text.command("poe-agent"));
console.log(color.green.bold("Completed"));
```

```ts
import { acp } from "toolcraft-design-rust";

const entries = [{ content: "Review changes", status: "in_progress" as const }];
console.log(acp.formatAgentPlan(entries).text);
const lines: string[] = [];
await acp.withAcpWriter(
  (line) => lines.push(line),
  async () => {
    acp.renderAgentPlan(entries);
  }
);
```

## Integration notes

This private package includes a native addon. Use the root entry point or flat
helper paths such as `toolcraft-design-rust/render-table`. It is an additive
implementation; existing Toolcraft applications continue to use their current
design package.

Prompt functions return the shared cancellation symbol, which `isCancel` checks.
`confirmOrCancel` instead throws `PromptCancelledError`. Pass an output writer
when embedding rendered content in another interface. Theme getters remain live,
so configured branding applies to subsequent rendering.

Template rendering supports sections, partials, lambdas, and JavaScript host
values. Partial cycles are rejected and nesting is limited to 100. The runtime
keeps host callbacks and native layout work separate; native bindings do not
imply that every operation is faster or available in browser runtimes.
