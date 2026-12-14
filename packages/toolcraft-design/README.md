# Toolcraft Design

Make a growing CLI feel like one application. Toolcraft Design supplies the prompts, tables, Markdown, progress indicators, dashboards, and explorers that let commands share the same colors, spacing, and interaction conventions.

Use it when a new command needs a clear way to ask for input or show ongoing work. Configure the theme once and compose the shared components, instead of inventing another status style and cancellation behavior in each screen.

```mermaid
flowchart LR
    Need["Commands need input, progress,<br/>and readable results"] --> Work["Compose shared themed UI components"]
    Work --> Result["A consistent terminal<br/>experience across the<br/>application"]
```

## Install

```sh
npm install toolcraft
```

`toolcraft-design` is currently distributed through `toolcraft`, not installed directly from npm as a standalone package. Import the design system from the bundled `toolcraft/design` entrypoint:

```ts
import {
  configureTheme,
  promptText,
  renderMarkdown,
  renderMarkdownHtml,
  renderTable,
  text
} from "toolcraft/design";
```

Flat subpath imports are also available through `toolcraft/design/*`. Use the kebab-case file name that matches the root export name:

```ts
import { renderMarkdownHtml } from "toolcraft/design/render-markdown-html";
import { renderTable } from "toolcraft/design/render-table";
import { renderDetailCard } from "toolcraft/design/render-detail-card";
```

Inside this workspace, the design package exposes equivalent direct exports:

```ts
import { renderMarkdownHtml } from "toolcraft-design";
import { renderTable } from "toolcraft-design/render-table";
```

## Brand Theme

The default configuration is `{ brand: "purple", label: "Poe" }`. Configure the package before producing design-system output:

```ts
import { configureTheme, getThemeConfig, resetTheme } from "toolcraft-design";

configureTheme({ brand: "blue", label: "Toolcraft" });

console.log(getThemeConfig());
// { brand: "blue", label: "Toolcraft" }

resetTheme();
```

`configureTheme` accepts either or both fields and merges them into the current configuration. It throws for an unknown brand. `getThemeConfig` returns a copy of the current configuration, and `resetTheme` restores the purple `Poe` defaults.

The built-in brands are:

- `purple`: `#a200ff`
- `blue`: `#2f6fed`
- `green`: `#1f9d57`

Register another brand by adding a `Brand` to the exported `brands` registry before selecting it:

```ts
import { brands, configureTheme, type Brand } from "toolcraft-design";

const orange: Brand = {
  name: "orange",
  primary: "#f97316"
};

brands.orange = orange;
configureTheme({ brand: "orange", label: "My CLI" });
```

The registry key and `Brand.name` should match. Brand primary colors are CSS-style hex strings used to build light and dark terminal palettes.

## API

### Tokens

- `tokens`: namespace containing the token exports.
- `brand`: the default purple brand color.
- `dark`, `light`: built-in purple `ThemePalette` values.
- `brands`: mutable registry of available brands.
- `spacing`, `typography`, `widths`: shared design token collections.
- Types: `Brand`, `ThemeName`, `ThemePalette`.

### Components

- `text`, `color`, `symbols`: text styles, color helpers, and terminal symbols.
- `createLogger`, `logger`: styled logger creation and the default logger.
- `helpFormatter`, `helpFormatterPlain`: styled and plain help formatting APIs.
- `formatColumns`, `formatCommand`, `formatUsage`, `formatOption`, `formatCommandList`, `formatOptionList`: individual help-formatting functions.
- `formatCommandNotFound`, `formatCommandNotFoundPanel`: command error rendering.
- `renderTable`, `renderDetailCard`, `renderInspectorCard`, `renderResourceBrowser`: tabular, detail-card, inspector-panel, and grouped resource-browser rendering.
- `getTemplatePartialNames`, `renderTemplate`, `resolveTemplatePartials`: template rendering utilities.
- `openExternal`: opens a URL or file with the platform browser command.
- Types: `Color`, `LoggerOutput`, `CommandInfo`, `OptionInfo`, `FormatColumnsOptions`, `TableColumn`, `RenderTableOptions`, `DetailCardRow`, `DetailCardSection`, `RenderDetailCardOptions`, `RenderTemplateOptions`, `TemplateEscape`.

### Prompts

- `prompts`: namespace containing the prompt exports.
- `intro`, `introPlain`, `outro`, `note`: prompt flow presentation.
- `select`, `multiselect`, `promptText`, `confirm`, `confirmOrCancel`, `password`: interactive inputs. The prompt text function is exported as `promptText` at the package root and as `text` on `prompts`.
- `spinner`, `withSpinner`: spinner APIs.
- `isCancel`, `cancel`, `log`, `PromptCancelledError`: cancellation and prompt logging utilities.
- `promptTheme`: the brand-aware prompt theme.
- Types: `SelectOptions`, `MultiselectOptions`, `TextOptions`, `ConfirmOptions`, `PasswordOptions`, `SpinnerOptions`, `WithSpinnerOptions`.

```ts
await runExplorer({
  title: "Plans",
  panes: [
    { id: "plans", kind: "list", title: "Plans", rows: loadPlans },
    { id: "preview", kind: "detail", title: "Preview", render: renderPlan }
  ],
  actions: [
    { id: "edit", label: "Edit", accelerator: "e", handler: editPlan },
    { id: "remove", label: "Remove", destructive: true, handler: removePlan }
  ]
});
```

| Input                                 | Behavior                             |
| ------------------------------------- | ------------------------------------ |
| Printable text / paste                | Filter the focused list              |
| Up, Down, PageUp, PageDown, Home, End | Navigate                             |
| Ctrl+U, Ctrl+D                        | Move half a page                     |
| Enter                                 | Open the action menu                 |
| Ctrl+P                                | Open the command palette             |
| Tab                                   | Cycle pane focus                     |
| Space                                 | Toggle selection                     |
| Escape                                | Dismiss, clear the filter, then quit |
| Ctrl+C                                | Quit immediately                     |

```ts
import { parse, render, renderHtml, renderMarkdownHtml } from "toolcraft-design";

const markdown = "# Status\n\nUse `poe-code configure`.";
const { ast } = parse(markdown);

console.log(render(ast));
console.log(renderHtml(ast));
console.log(renderMarkdownHtml(markdown));
```

```html
<h1>Status</h1>
<p>Use <code>poe-code configure</code>.</p>
```

````ts
import { renderMarkdown, renderMarkdownHtml } from "toolcraft-design";

const html = renderMarkdownHtml('```ts\nconst value = "hello";\n```', {
  syntaxHighlight: true
});
const terminal = renderMarkdown('```ts\nconst value = "hello";\n```', {
  syntaxHighlight: true
});
````

```html
<pre><code class="language-ts"><span class="tc-token-keyword">const</span> value = <span class="tc-token-string">&quot;hello&quot;</span>;</code></pre>
```

HTML output is a fragment, not a full HTML document:

Raw HTML in Markdown is escaped by default. Pass `{ allowRawHtml: true }` only when the input is trusted.

## Environment Variables

### Theme and Brand

- `POE_CODE_THEME`: forces the rendering mode when set to `light` or `dark`. It takes precedence over `POE_THEME` and automatic terminal theme detection.
- `POE_THEME`: legacy light/dark override used when `POE_CODE_THEME` is not set to a valid mode.
- `POE_BRAND`: debug-only built-in or registered brand override. An explicit `configureTheme({ brand })` call takes precedence. Unknown values are ignored.
- `APPLE_INTERFACE_STYLE`: automatic macOS theme hint used when no valid explicit light/dark override is present.
- `VSCODE_COLOR_THEME_KIND`: automatic VS Code theme hint used after the macOS hint.
- `COLORFGBG`: terminal foreground/background hint used after the macOS and VS Code hints. Rendering defaults to dark when no hint resolves a mode.

### Prompts

- `POE_NO_PROMPT`: when set to `1` in non-TTY contexts, `confirm`, `select`, and `multiselect` accept their default or initial values instead of throwing an interactive TTY error.

### Node 18 Smoke

After building the package, verify the prompt entrypoint under Node 18 with:

```sh
nvm exec 18.18 node packages/toolcraft-design/scripts/check-node18.mjs
```

### Output and Color

- `OUTPUT_FORMAT`: selects `terminal`, `markdown`, or `json` output for components that use the output-format resolver. Invalid or missing values default to `terminal`.
- `FORCE_COLOR`: enables color when present and not `0`, taking precedence over `NO_COLOR`.
- `NO_COLOR`: disables color when `FORCE_COLOR` does not enable it.
- `TERM`: participates in color support detection; an unset or `dumb` terminal disables color unless forced.
- `POE_NO_SPINNER`: uses non-animated spinner behavior when set to `1`.
