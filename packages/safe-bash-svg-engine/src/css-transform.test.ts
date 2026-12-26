import { expect, test } from "vitest";
import { decodePng, PdfDocument, renderDisplayListToPngSteps } from "@poe-code/pdf-ast";
import { drainCooperativeSteps } from "safe-bash-contracts/yield";
import { renderSvgDocument } from "./index.js";

// Recorded from librsvg 2.58.0/Cairo using in-memory SVG input.
const rgba = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP8AAP//AAD//wAA//8AAP//AAD//wAA/wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP8AAP//AAD//wAA//8AAP//AAD//wAA/wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP8AAP//AAD//wAA//8AAP//AAD//wAA/wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP8AAP//AAD//wAA//8AAP//AAD//wAA/wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP8AAP//AAD//wAA//8AAP//AAD//wAA/wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP8AAP//AAD//wAA//8AAP//AAD//wAA/wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const fixtures = [
  {
    "name": "attribute-translate",
    "source": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"16\"><rect x=\"2\" y=\"2\" width=\"6\" height=\"6\" fill=\"red\" transform=\"translate(8 4)\"/></svg>",
    "width": 24,
    "height": 16,
    rgba
  },
  {
    "name": "inline-translate",
    "source": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"16\"><rect x=\"2\" y=\"2\" width=\"6\" height=\"6\" fill=\"red\" style=\"transform:translate(8px,4px)\"/></svg>",
    "width": 24,
    "height": 16,
    rgba
  },
  {
    "name": "stylesheet-translate",
    "source": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"16\"><style>rect { transform:translate(8px,4px) }</style><rect x=\"2\" y=\"2\" width=\"6\" height=\"6\" fill=\"red\"/></svg>",
    "width": 24,
    "height": 16,
    rgba
  },
  {
    "name": "inline-matrix",
    "source": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"16\"><rect x=\"2\" y=\"2\" width=\"6\" height=\"6\" fill=\"red\" style=\"transform:matrix(1,0,0,1,8,4)\"/></svg>",
    "width": 24,
    "height": 16,
    rgba
  },
  {
    "name": "attribute-matrix",
    "source": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"16\"><rect x=\"2\" y=\"2\" width=\"6\" height=\"6\" fill=\"red\" transform=\"matrix(1 0 0 1 8 4)\"/></svg>",
    "width": 24,
    "height": 16,
    rgba
  }
];
for (const fixture of fixtures) for (const artwork of [false, true]) {
  test(`${fixture.name}; artwork=${artwork}`, async () => {
    const source = artwork ? fixture.source.replace("</svg>", '<path d="M0 0A1 1 0 0 0 0 0"/></svg>') : fixture.source;
    const image = decodePng(await renderSvgDocument(source, "png"));
    expect([image.width, image.height]).toEqual([fixture.width, fixture.height]);
    expect(Buffer.from(image.data)).toEqual(Buffer.from(fixture.rgba, "base64"));
    const page = PdfDocument.load(await renderSvgDocument(source, "pdf")).getPage(0);
    const display = page.evaluateDisplayList();
    expect(display.paths).toHaveLength(artwork ? 0 : 1);
    const pdfImage = decodePng(await drainCooperativeSteps(renderDisplayListToPngSteps(display, {
      scale: 96 / 72, transparent: true
    }), new AbortController().signal));
    expect([pdfImage.width, pdfImage.height]).toEqual([fixture.width, fixture.height]);
    expect(Buffer.from(pdfImage.data)).toEqual(Buffer.from(fixture.rgba, "base64"));
  });
}

for (const artwork of [false, true]) {
  test.each([
    ["translate(8PX,4pX)", "translate(8 4)"],
    ["translate(6pt,3pt)", "translate(8 4)"],
    ["translate(.5pc,.25pc)", "translate(8 4)"],
    ["translate(.125in,.0625in)", "translate(12 6)"],
    ["translate(.3175cm,1.5875mm)", "translate(12 6)"],
    ["translate(1em,1ex)", "translate(8 4)"],
    ["translateX(8px) translateY(4px)", "translate(8 4)"],
    ["translate(12px,0px) rotate(90deg)", "translate(12 0) rotate(90)"],
    ["translate(12px,0px) rotate(100grad)", "translate(12 0) rotate(90)"],
    ["translate(12px,0px) rotate(1.5707963267948966rad)", "translate(12 0) rotate(90)"],
    ["translate(12px,0px) rotate(.25turn)", "translate(12 0) rotate(90)"],
    ["skewX(45deg)", "skewX(45)"],
    ["skewY(.125turn)", "skewY(45)"]
  ])(`preserves CSS units in PNG and PDF (artwork=${artwork}): %s`, async (css, attribute) => {
    const source = (transform: string) => `<svg width="24" height="16"><g font-size="8"><rect x="2" y="2" width="6" height="6" fill="red" ${transform}/></g>${artwork ? '<path d="M0 0A1 1 0 0 0 0 0"/>' : ""}</svg>`;
    for (const format of ["png", "pdf"] as const) {
      const expected = await renderSvgDocument(source(`transform="${attribute}"`), format);
      const actual = await renderSvgDocument(source(`style="transform:${css}"`), format);
      if (format === "png") expect(decodePng(actual)).toEqual(decodePng(expected));
      else expect(PdfDocument.load(actual).getPage(0).evaluateDisplayList())
        .toEqual(PdfDocument.load(expected).getPage(0).evaluateDisplayList());
    }
  });
}
