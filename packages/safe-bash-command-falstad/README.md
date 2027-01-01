# Circuit simulation and previews

Render circuit diagrams, inspect electrical values, or embed a live offline
preview from Falstad legacy text or XML. Source files can use `.falstad` or `.circuit`;
the command also accepts any filename or stdin.

```ts
import { falstadCommands } from "poe-code/safe-bash/falstad";

shell.use(falstadCommands());
await shell.exec("falstad timer.falstad --time 0.01 -o timer.svg");
await shell.exec("falstad timer.falstad --time 0.01 --format json");
```

`falstad` is included in the browser playground command set. Register the plugin
with an independently installed `@poe-platform/safe-bash` shell, as above.

| Option | Behavior |
| --- | --- |
| `FILE` or `-` | Read a virtual file or stdin (default) |
| `-o FILE` | Write a virtual file; `-` writes stdout (default) |
| `--format svg\|json` | Diagram or time/terminal/branch measurements |
| `--time SECONDS` | Advance to a simulation time; default solves one timestep |
| `--theme light\|dark` | Select the diagram palette |
| `--help` | Show usage |

`createFalstadCommand`, `createFalstadCommands`, and `falstadCommands` accept
`{ limits?, replace?, drawingStyle? }`. Input, output, nodes, matrix size, steps and solver work
are bounded. Files and streams use Safe Bash's supplied filesystem, cancellation
signal, and output budget. The command never launches a host process.

For browser or native WebView surfaces, load the self-contained ESM artifact at
`packages/safe-bash-command-falstad/dist/browser.js`, or use the browser export:

```ts
import { mountCircuit } from "poe-code/safe-bash/falstad/browser";

const preview = mountCircuit(container, sourceText, { theme: "dark", paused: true });
preview.play();
preview.pause();
preview.dispose();
```

`mountCircuit` and the command factories accept an optional `drawingStyle` with a
readonly `styleSvg(svg: string): string` callback. The renderer applies it to each
complete SVG, including live frames, and checks the styled output byte limit.
Omitting it preserves the original output; JSON measurements are unaffected.

The host supplies controls. The preview renders SVG, pauses frame scheduling when
the document is hidden, and removes its owned DOM/listeners on disposal. Call
`pause()` when an offscreen panel is hidden and `dispose()` when it is removed.
No network assets, external fonts, runtime imports, or WASM binary are required.
Styles use SVG presentation attributes and CSSOM properties, without injected
style elements. Invalid input throws before mounting; a later simulation failure
stops playback and displays its diagnostic.

The JS SDK also exports `parseCircuit`, `CircuitSimulation`, `renderCircuit`,
and `formatQuantity`. Advance the simulation explicitly and render each snapshot
for deterministic animation frames. Playback speed and encoded video frame rate
are separate from the circuit's electrical timestep.

See the [engine's supported components and model limits](../safe-bash-circuit-engine/README.md).
The engine is an independent implementation of the supported plain-text format;
unsupported components are errors, not skipped circuit branches. These are
private workspaces bundled into poe-code. The browser preview has no runtime
dependencies; the shell plugin uses the published `@poe-platform/safe-bash` peer.
