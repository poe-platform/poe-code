import { settings, plugin } from "safe-bash-graphviz-engine/common";
import { createLazyCommandLoader, createLazyCommands } from "./plugins/lazy-command.js";

type DotModule = typeof import("./commands/dot/index.js");
type NeatoModule = typeof import("./commands/neato/index.js");
type SvgoModule = typeof import("./commands/svgo/index.js");
type GraphvizModule = typeof import("./commands/graphviz/index.js");
const loadDot = createLazyCommandLoader(() => import("./commands/dot/index.js"));
const loadNeato = createLazyCommandLoader(() => import("./commands/neato/index.js"));
const loadSvgo = createLazyCommandLoader(() => import("./commands/svgo/index.js"));
const layoutDescription = "Render DOT graphs as SVG, raster images or layout data";

export const createDotCommands: DotModule["createDotCommands"] = (options = {}) => {
  const captured = { ...options, limits: settings(options) };
  return createLazyCommands([{ name: "dot", description: layoutDescription }], async () => {
    const module = await loadDot();
    return () => module.createDotCommands(captured);
  }, options);
};
export const createDotCommand: DotModule["createDotCommand"] = options => createDotCommands(options)[0]!;
export const dotCommands: DotModule["dotCommands"] = (options = {}) =>
  plugin("dot-commands", createDotCommands(options), options.replace);

export const createNeatoCommands: NeatoModule["createNeatoCommands"] = (options = {}) => {
  const captured = { ...options, limits: settings(options) };
  return createLazyCommands([{ name: "neato", description: layoutDescription }], async () => {
    const module = await loadNeato();
    return () => module.createNeatoCommands(captured);
  }, options);
};
export const createNeatoCommand: NeatoModule["createNeatoCommand"] = options => createNeatoCommands(options)[0]!;
export const neatoCommands: NeatoModule["neatoCommands"] = (options = {}) =>
  plugin("neato-commands", createNeatoCommands(options), options.replace);

export const createSvgoCommands: SvgoModule["createSvgoCommands"] = (options = {}) => {
  const captured = { ...options, limits: settings(options) };
  return createLazyCommands([{ name: "svgo", description: "Optimize SVG documents" }], async () => {
    const module = await loadSvgo();
    return () => module.createSvgoCommands(captured);
  }, options);
};
export const createSvgoCommand: SvgoModule["createSvgoCommand"] = options => createSvgoCommands(options)[0]!;
export const svgoCommands: SvgoModule["svgoCommands"] = (options = {}) =>
  plugin("svgo-commands", createSvgoCommands(options), options.replace);

export const createGraphvizCommands: GraphvizModule["createGraphvizCommands"] = (options = {}) => [
  ...createDotCommands(options), ...createNeatoCommands(options), ...createSvgoCommands(options)
];
export const graphvizCommands: GraphvizModule["graphvizCommands"] = (options = {}) =>
  plugin("graphviz", createGraphvizCommands(options), options.replace);
