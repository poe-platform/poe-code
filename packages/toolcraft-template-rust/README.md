# Toolcraft Templates

Reuse prompt and configuration text while filling in the values that change between runs. The Rust template core renders supported variables, sections, lambdas, and partials, with line-and-column diagnostics when a template is malformed.

Use it when several workflows share instructions or configuration fragments. Partial discovery and cycle diagnostics make those dependencies visible instead of leaving each caller to manage recursive text inclusion.

```mermaid
flowchart LR
    Need["Shared prompt template and<br/>run-specific values"] --> Work["Resolve partials and render<br/>the supported template syntax"]
    Work --> Result["Ready-to-use instructions or configuration"]
```

## What you can do

| API                       | Use                                                      |
| ------------------------- | -------------------------------------------------------- |
| `renderTemplate`          | Render escaped variables, sections, lambdas and partials |
| `getTemplatePartialNames` | Discover referenced partials in encounter order          |
| `resolveTemplatePartials` | Expand nested partials with cycle diagnostics            |

## Get started

```ts
import { renderTemplate } from "toolcraft-template-rust";

const prompt = renderTemplate("Hello {{name}}", { name: "Ada" });
const config = renderTemplate("{{value}}", { value: "<raw>" }, { escape: "none" });
```

## Usage notes

Render prompt and configuration templates with an own Rust core and no npm runtime
dependencies. This private package provides the template engine shared by the
additive Rust design and configuration packages.
