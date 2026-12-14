# Toolcraft Templates

Render prompts and configuration with variables, sections, lambdas, and partials. The Rust template core preserves JavaScript string positions and reports malformed templates with line and column information.

```mermaid
flowchart LR
    Input["Template and values"] --> Work["Template engine"]
    Work --> Output["Rendered prompt or config"]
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
