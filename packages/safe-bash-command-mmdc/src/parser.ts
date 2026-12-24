import { parseArchitecture } from "./parsers/architecture.js";
import { parseRadar } from "./parsers/radar.js";
import { parseInfo } from "./parsers/info.js";
import { parsePacket } from "./parsers/packet.js";
import { parseKanban } from "./parsers/kanban.js";
import { parseTreemap } from "./parsers/treemap.js";
import { parseBlock } from "./parsers/block.js";
import { parseChart } from "./parsers/charts.js";
import { parseSankey } from "./parsers/sankey.js";
import { parseRequirement } from "./parsers/requirement.js";
import { parseC4 } from "./parsers/c4.js";
import { parseJourney } from "./parsers/journey.js";
import { parseGitGraph } from "./parsers/gitGraph.js";
import { parseTimeline } from "./parsers/timeline.js";
import { parseGantt } from "./parsers/gantt.js";
import { parseMindmap } from "./parsers/mindmap.js";
import { drainWork } from "./work.js";
import { scanStatementsSteps } from "./scanner.js";
import { parseFlowchartSteps } from "./parsers/flowchart.js";
import { parseSequenceDiagramSteps } from "./parsers/sequence.js";
import { parseStateDiagramSteps } from "./parsers/state.js";
import { parseClassDiagramSteps } from "./parsers/class.js";
import { parseErDiagramSteps } from "./parsers/er.js";
import { parsePie } from "./parsers/pie.js";
import {
  admitMermaidLimits,
  MermaidBudget,
  MermaidError,
  type MermaidDocument,
  type MermaidParseOptions
} from "./contracts.js";





import { readWord } from "./parser-utils.js";


export function* parseMermaidSteps(
  source: string,
  options?: MermaidParseOptions
): Generator<void, MermaidDocument, void> {
  yield;



  const limits = admitMermaidLimits(options?.limits);
  const budget = options?.budget ?? new MermaidBudget(limits, options?.signal);
  const metadata: { title?: string; config?: Record<string, unknown> } = {};
  const statements = (yield* scanStatementsSteps(source, budget, metadata));
  const complete = (document: MermaidDocument): MermaidDocument => ({ ...document, title: document.title ?? metadata.title, config: metadata.config });
  const first = statements[0]!;
  const headWord = readWord(first.text, 0).word;
  if (headWord.startsWith("info")) return { ...(yield* parseInfo(statements, budget)), config: metadata.config };
  if (headWord === "packet" || headWord === "packet-beta") return complete(yield* parsePacket(statements, budget));

  if (headWord === "flowchart" || headWord === "graph") {
    return complete(yield* parseFlowchartSteps(statements, budget));
  }
  if (headWord === "sequenceDiagram") {
    return complete(yield* parseSequenceDiagramSteps(statements, budget));
  }
  if (headWord === "stateDiagram-v2" || headWord === "stateDiagram") {
    return complete(yield* parseStateDiagramSteps(statements, budget));
  }
  if (headWord === "classDiagram") {
    return complete(yield* parseClassDiagramSteps(statements, budget));
  }
  if (headWord === "erDiagram") {
    return complete(yield* parseErDiagramSteps(statements, budget));
  }

  if (headWord === "kanban") return complete(yield* parseKanban(statements, budget));

  if (headWord === "architecture" || headWord === "architecture-beta") return complete(yield* parseArchitecture(statements, budget));

  if (headWord === "mindmap") return complete(yield* parseMindmap(statements, budget));

  if (headWord === "gantt") return complete(yield* parseGantt(statements, budget));

  if (headWord === "timeline") return complete(yield* parseTimeline(statements, budget));

  if (headWord === "gitGraph") return complete(yield* parseGitGraph(statements, budget));

  if (headWord === "journey") return complete(yield* parseJourney(statements, budget));

  if (headWord === "requirementDiagram") return complete(yield* parseRequirement(statements, budget));
  if (["C4Context", "C4Container", "C4Component", "C4Dynamic", "C4Deployment"].includes(headWord)) return complete(yield* parseC4(statements, budget));

  if (headWord === "quadrantChart") return complete(yield* parseChart(statements, budget, "quadrant"));
  if (headWord === "xychart-beta" || headWord === "xychart") return complete(yield* parseChart(statements, budget, "xy"));
  if (headWord === "sankey-beta" || headWord === "sankey") return complete(yield* parseSankey(statements, budget));

  if (headWord === "block-beta" || headWord === "block") return complete(yield* parseBlock(statements, budget));

  if (["radar", "radar:", "radar-beta", "radar-beta:"].includes(headWord)) return complete(yield* parseRadar(statements, budget));

  if (headWord === "treemap" || headWord === "treemap-beta") return complete(yield* parseTreemap(statements, budget));

  if (headWord === "pie") return complete(parsePie(statements, budget));

  throw new MermaidError(
    "E_UNSUPPORTED",
    `Unsupported or unrecognized Mermaid diagram family '${headWord}'`,
    {
      span: {
        offset: first.offset,
        line: first.line,
        column: first.column,
        length: headWord.length
      }
    }
  );
}

export function parseMermaid(source: string, options?: MermaidParseOptions): MermaidDocument {
  return drainWork(parseMermaidSteps(source, options));
}
