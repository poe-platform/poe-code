import { expect, test } from "vitest";
import { optimizeSvg } from "./optimizer.js";

// Recorded SVGO 4.0.0 preset-default output.
test("cleans IDs, colors and default attributes while converting shapes", () => {
  expect(
    optimizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect id="unused-long-id" x="0" y="0" width="100" height="50" fill="#ff0000"/></svg>'
    )
  ).toBe('<svg xmlns="http://www.w3.org/2000/svg"><path fill="red" d="M0 0h100v50H0z"/></svg>');
});

test.each([
  [
    "inlines styles",
    '<svg><style>.paint { fill: #ff0000; stroke: none; }</style><rect class="paint" width="10" height="20"/></svg>',
    '<svg><path d="M0 0h10v20H0z" style="fill:red;stroke:none"/></svg>'
  ],
  [
    "minifies shared styles",
    '<svg><style>.paint { fill: #ff0000; } .unused { fill: #ffffff; }</style><rect class="paint" width="10" height="20"/><circle class="paint" cx="30" cy="30" r="5"/></svg>',
    '<svg><style>.paint{fill:red}</style><path d="M0 0h10v20H0z" class="paint"/><circle cx="30" cy="30" r="5" class="paint"/></svg>'
  ],
  [
    "merges paths",
    '<svg><path d="M0 0L10 0"/><path d="M20 0L30 0"/></svg>',
    '<svg><path d="M0 0h10M20 0h10"/></svg>'
  ],
  [
    "applies transforms",
    '<svg><g transform="translate(10,20) translate(5,0)"><path d="M0 0L10 0"/></g></svg>',
    '<svg><path d="M15 20h10"/></svg>'
  ]
])("%s using the default preset", (_name, source, expected) => {
  expect(optimizeSvg(source)).toBe(expected);
});

test("keeps referenced IDs consistent and preserves mixed text when pretty printing", () => {
  const result = optimizeSvg(
    '<svg><defs><linearGradient id="long-gradient"><stop stop-color="#ff0000"/></linearGradient></defs><rect width="10" height="10" fill="url(#long-gradient)"/><text>Hello <tspan>world</tspan>!</text></svg>',
    { pretty: true, indent: 4 }
  );
  expect(result).toContain('id="a"');
  expect(result).toContain('fill="url(#a)"');
  expect(result).toContain("<text>Hello <tspan>world</tspan>!</text>");
  expect(result).toContain("\n    <defs>");
});

test("retains XML and option validation without DTD entity expansion", () => {
  expect(() => optimizeSvg(`<svg>${"<g>".repeat(256)}${"</g>".repeat(256)}</svg>`)).toThrow(
    "XML nesting exceeds 256"
  );
  expect(() => optimizeSvg("<html/>")).toThrow("Expected SVG root");
  expect(() => optimizeSvg("<svg><g></svg>")).toThrow("Malformed XML");
  expect(() =>
    optimizeSvg('<!DOCTYPE svg [<!ENTITY custom "expanded">]><svg><text>&custom;</text></svg>')
  ).toThrow("Invalid character entity");
  expect(optimizeSvg('<!DOCTYPE svg SYSTEM "https://example.invalid/svg.dtd"><svg/>')).toBe(
    "<svg/>"
  );
  expect(() => optimizeSvg("<svg/>", { precision: 16 })).toThrow("precision");
  expect(() => optimizeSvg("<svg/>", { indent: -1 })).toThrow("indent");
});

test.each([
  [
    "switch alternatives",
    '<svg><switch><g><rect width="10" height="10"/><circle cx="20" cy="5" r="5"/></g><rect width="30" height="10"/></switch></svg>',
    '<svg><switch><g><path d="M0 0h10v10H0z"/><circle cx="20" cy="5" r="5"/></g><path d="M0 0h30v10H0z"/></switch></svg>'
  ],
  [
    "animation targets",
    '<svg><g><animate attributeName="opacity" values="0;1" dur="1s"/><circle r="5"/></g><circle cx="20" r="5"/></svg>',
    '<svg><g><animate attributeName="opacity" dur="1s" values="0;1"/><circle r="5"/></g><circle cx="20" r="5"/></svg>'
  ],
  [
    "group selector styles",
    '<svg><style>g > rect {fill: red}</style><g><rect width="10" height="10"/><circle cx="20" r="5"/></g></svg>',
    '<svg><path d="M0 0h10v10H0z" style="fill:red"/><circle cx="20" r="5"/></svg>'
  ],
  [
    "plain group collapsing",
    '<svg><g><circle r="5"/></g></svg>',
    '<svg><circle r="5"/></svg>'
  ]
])("preserves %s when collapsing groups", (_name, source, expected) => {
  expect(optimizeSvg(source)).toBe(expected);
});

// Recorded SVGO 4.0.0 preset-default output; comments retain their document position.
test.each([
  [
    "before the root",
    '<!--! Artist 2026 --><svg><circle r="4"/></svg>',
    '<!--! Artist 2026--><svg><circle r="4"/></svg>'
  ],
  [
    "inside the root",
    '<svg><!--! Artist 2026 --><circle r="4"/></svg>',
    '<svg><!--! Artist 2026--><circle r="4"/></svg>'
  ],
  [
    "after the root",
    '<svg><circle r="4"/></svg><!--! Artist 2026 -->',
    '<svg><circle r="4"/></svg><!--! Artist 2026-->'
  ],
  [
    "among ordinary comments",
    '<!-- ordinary --><!--! Artist 2026 --><svg><!-- ordinary --><circle r="4"/><!--! License --></svg><!-- ordinary -->',
    '<!--! Artist 2026--><svg><circle r="4"/><!--! License--></svg>'
  ],
  [
    "around a DTD",
    '<!--! Artist 2026 --><!DOCTYPE svg SYSTEM "https://example.invalid/svg.dtd"><!--! License --><svg><circle r="4"/></svg>',
    '<!--! Artist 2026--><!--! License--><svg><circle r="4"/></svg>'
  ]
])("preserves attribution %s through repeated optimization", (_name, source, expected) => {
  const result = optimizeSvg(source);
  expect(result).toBe(expected);
  expect(optimizeSvg(result)).toBe(expected);
});
