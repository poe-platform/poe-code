import { readProbeToken } from "./token.js";

// FFmpeg n7.1 ffprobe section tree, keyed by unique section names.
const children: Record<string, readonly string[]> = {
  root: ["chapters", "format", "frames", "programs", "stream_groups", "streams", "packets", "error", "program_version", "library_versions", "pixel_formats"],
  chapters: ["chapter"],
  chapter: ["chapter_tags"],
  format: ["format_tags"],
  frames: ["frame", "subtitle"],
  frame: ["frame_tags", "frame_side_data_list", "logs"],
  frame_side_data_list: ["frame_side_data"],
  frame_side_data: ["timecodes", "frame_side_data_components"],
  timecodes: ["timecode"],
  frame_side_data_components: ["frame_side_data_component"],
  frame_side_data_component: ["frame_side_data_pieces"],
  frame_side_data_pieces: ["frame_side_data_piece"],
  logs: ["log"],
  packets: ["packet"],
  packets_and_frames: ["packet"],
  packet: ["packet_tags", "packet_side_data_list"],
  packet_side_data_list: ["packet_side_data"],
  programs: ["program"],
  program: ["program_tags", "program_streams"],
  program_streams: ["program_stream"],
  program_stream: ["program_stream_disposition", "program_stream_tags"],
  stream_groups: ["stream_group"],
  stream_group: ["stream_group_tags", "stream_group_disposition", "stream_group_components", "stream_group_streams", "stream_group_side_data_list"],
  stream_group_side_data_list: ["stream_group_side_data"],
  stream_group_components: ["stream_group_component"],
  stream_group_component: ["subcomponents"],
  subcomponents: ["subcomponent"],
  subcomponent: ["stream_group_pieces"],
  stream_group_pieces: ["stream_group_piece"],
  stream_group_piece: ["subpieces"],
  subpieces: ["subpiece"],
  subpiece: ["blocks"],
  blocks: ["block"],
  stream_group_streams: ["stream_group_stream"],
  stream_group_stream: ["stream_group_stream_disposition", "stream_group_stream_tags"],
  streams: ["stream"],
  stream: ["stream_disposition", "stream_tags", "stream_side_data_list"],
  stream_side_data_list: ["stream_side_data"],
  library_versions: ["library_version"],
  pixel_formats: ["pixel_format"],
  pixel_format: ["pixel_format_flags", "pixel_format_components"],
  pixel_format_components: ["pixel_format_component"]
};
const aliases: Record<string, readonly string[]> = {
  tags: ["chapter_tags", "format_tags", "frame_tags", "packet_tags", "program_tags", "program_stream_tags", "stream_group_tags", "stream_group_stream_tags", "stream_tags"],
  side_data_list: ["frame_side_data_list", "packet_side_data_list", "stream_side_data_list"],
  side_data: ["frame_side_data", "packet_side_data", "stream_side_data"],
  streams: ["streams", "program_streams", "stream_group_streams"],
  stream: ["stream", "program_stream", "stream_group_stream"],
  disposition: ["stream_disposition", "program_stream_disposition", "stream_group_disposition", "stream_group_stream_disposition"],
  components: ["frame_side_data_components", "stream_group_components", "pixel_format_components"],
  component: ["frame_side_data_component", "stream_group_component", "pixel_format_component"],
  pieces: ["frame_side_data_pieces", "stream_group_pieces"],
  piece: ["frame_side_data_piece", "stream_group_piece"],
  flags: ["pixel_format_flags"]
};
export const probeSections = new Set([
  ...Object.keys(children), ...Object.values(children).flat(), ...Object.keys(aliases)
]);

// Flags from the ffprobe section schema; hierarchy and names are shared with selection.
const arraySections = new Set([
  "chapters", "frames", "frame_side_data_list", "timecodes", "frame_side_data_components",
  "frame_side_data_pieces", "logs", "packets", "packets_and_frames", "packet_side_data_list",
  "programs", "program_streams", "stream_groups", "stream_group_side_data_list",
  "stream_group_components", "subcomponents", "stream_group_pieces", "subpieces", "blocks",
  "stream_group_streams", "streams", "stream_side_data_list", "library_versions",
  "pixel_formats", "pixel_format_components"
]);
const typedSections = new Set([
  "frame_side_data", "frame_side_data_component", "frame_side_data_piece", "packet_side_data",
  "stream_group_component", "subcomponent", "stream_group_piece", "subpiece", "block",
  "stream_side_data", "stream_group_side_data"
]);

export function* formatProbeSections(section = "root", depth = 0): Generator<string> {
  if (depth === 0) yield "Sections:\n"
    + "W... = Section is a wrapper (contains other sections, no local entries)\n"
    + ".A.. = Section contains an array of elements of the same type\n"
    + "..V. = Section may contain a variable number of fields with variable keys\n"
    + "...T = Section contain a unique type\n"
    + "FLAGS NAME/UNIQUE_NAME\n----\n";
  const name = Object.entries(aliases).find(([, names]) => names.includes(section))?.[0] ?? section;
  const typed = typedSections.has(section);
  const flags = (section === "root" ? "W" : ".") + (arraySections.has(section) ? "A" : ".")
    + (name === "tags" || typed ? "V" : ".") + (typed ? "T" : ".");
  yield `${flags}${" ".repeat(Math.max(1, depth * 4))}  ${name}${name === section ? "" : `/${section}`}\n`;
  for (const child of children[section] ?? []) yield* formatProbeSections(child, depth + 1);
}

export function* parseEntrySelections(input: string): Generator<{ section: string; fields: string[] | null }> {
  let at = 0;
  while (at < input.length) {
    const section = readProbeToken(input, at, "=:");
    at = section.at;
    let fields: string[] | null = null;
    if (input[at] === "=") {
      at++;
      fields = [];
      while (at < input.length && input[at] !== ":") {
        const field = readProbeToken(input, at, ",:");
        // Field names are case insensitive; section names remain case sensitive.
        fields.push(field.text.toLowerCase());
        at = field.at;
        if (input[at] !== ",") break;
        at++;
      }
    }
    yield { section: section.text, fields };
    if (at < input.length) at++;
  }
}

export function parseEntryFilter(showEntries: string | readonly string[] | undefined): Map<string, Set<string> | null> {
  const entries = new Map<string, Set<string> | null>();
  function select(section: string, fields: string[] | null): void {
    if (fields === null) entries.set(section, null);
    else {
      const selected = entries.get(section) ?? new Set<string>();
      for (const field of fields) selected.add(field);
      entries.set(section, selected);
    }
    if (fields === null) for (const child of children[section] ?? []) select(child, null);
  }
  for (const input of typeof showEntries === "string" ? [showEntries] : showEntries ?? []) {
    for (const { section, fields } of parseEntrySelections(input)) {
      for (const match of aliases[section] ?? [section]) select(match, fields);
    }
  }
  return entries;
}

export function includesEntries(entries: ReadonlyMap<string, ReadonlySet<string> | null>, section: string): boolean {
  return entries.has(section) && entries.get(section)?.size !== 0 ||
    (children[section] ?? []).some(child => includesEntries(entries, child));
}
