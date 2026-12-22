import { Connector } from "./connectors-model.js";
import { expect, it } from "vitest";
import { applyConnectorUpdate, createConnectorXml, readConnector } from "./connectors.js";
import { parseXmlPart } from "./xml.js";
import { child, required } from "./masters.js";

const coordinates = {
  kind: "STRAIGHT" as const,
  beginX: { value: 1, unit: "in" as const },
  beginY: { value: 1, unit: "in" as const },
  endX: { value: 2, unit: "in" as const },
  endY: { value: 2, unit: "in" as const }
};
const parse = (xml: string) => parseXmlPart(new TextEncoder().encode(xml));

it.each(["none", "triangle", "stealth", "diamond", "oval", "arrow"] as const)(
  "creates and reads %s markers at logical endpoints across flips",
  (marker) => {
    for (const flipX of [false, true])
      for (const flipY of [false, true]) {
        const xml = parse(
          createConnectorXml(1, {
            ...coordinates,
            endX: { value: flipX ? 0 : 2, unit: "in" },
            endY: { value: flipY ? 0 : 2, unit: "in" },
            beginMarker: "diamond",
            endMarker: marker
          })
        );
        expect(readConnector(xml.root)).toMatchObject({
          beginMarker: "diamond",
          endMarker: marker,
          flipHorizontal: flipX,
          flipVertical: flipY
        });
        const line = child(
          required(xml.root, "spPr"),
          "ln",
          "http://schemas.openxmlformats.org/drawingml/2006/main"
        )!;
        expect(
          child(line, "headEnd")?.attributes.find((a) => a.name.localName === "type")?.value
        ).toBe("diamond");
        expect(
          child(line, "tailEnd")?.attributes.find((a) => a.name.localName === "type")?.value
        ).toBe(marker);
      }
  }
);

it("keeps new connectors undirected without writing marker XML", () => {
  const xml = parse(createConnectorXml(1, coordinates));
  expect(readConnector(xml.root)).toMatchObject({ beginMarker: "none", endMarker: "none" });
  expect(xml.markup(xml.root, true)).not.toContain("End");
});

it("merges markers without changing dimensions, attachments, labels, links or geometry", () => {
  const xml = parse(
    createConnectorXml(1, coordinates)
      .replace(
        "<p:cNvCxnSpPr/>",
        '<p:cNvCxnSpPr><a:stCxn id="2" idx="0"/><a:endCxn id="3" idx="1"/></p:cNvCxnSpPr>'
      )
      .replace(
        'name="Connector 1"/>',
        'name="Choice"><a:hlinkClick action="ppaction://hlinksldjump"/></p:cNvPr>'
      )
      .replace(
        "</p:spPr>",
        '<a:ln w="12700"><a:prstDash val="dash"/><a:headEnd type="oval" w="lg" len="sm"/><a:tailEnd type="arrow" w="sm" len="lg"/></a:ln></p:spPr>'
      )
  );
  const updated = applyConnectorUpdate(xml, xml.root, {
    endMarker: "triangle",
    lineColor: "123456",
    lineWidth: { value: 2, unit: "pt" }
  });
  expect(readConnector(updated.root)).toMatchObject({
    ...readConnector(xml.root),
    endMarker: "triangle",
    lineColor: "123456",
    lineFillType: "solidFill",
    lineWidth: 25400
  });
  const markup = updated.markup(updated.root, true);
  expect(markup).toContain('<a:headEnd type="oval" w="lg" len="sm"/>');
  expect(markup).toContain('<a:tailEnd type="triangle" w="sm" len="lg"/>');
  expect(markup).toContain('<a:prstDash val="dash"/>');
  expect(markup).toContain('<a:hlinkClick action="ppaction://hlinksldjump"/>');
  const cleared = applyConnectorUpdate(updated, updated.root, { endMarker: "none" });
  expect(readConnector(cleared.root)).toMatchObject({ beginMarker: "oval", endMarker: "none" });
  expect(
    readConnector(applyConnectorUpdate(cleared, cleared.root, { name: "Renamed" }).root)
  ).toMatchObject({ beginMarker: "oval", endMarker: "none" });
});

it("writes markers in Strict DrawingML and rejects invalid values", () => {
  const xml = parse(
    createConnectorXml(
      1,
      { ...coordinates, endMarker: "triangle" },
      "http://purl.oclc.org/ooxml/presentationml/main"
    )
  );
  expect(
    child(
      child(required(xml.root, "spPr"), "ln", "http://purl.oclc.org/ooxml/drawingml/main")!,
      "tailEnd"
    )!.name.namespace
  ).toBe("http://purl.oclc.org/ooxml/drawingml/main");
  for (const value of ["TRIANGLE", "", "bogus", null, 1, {}]) {
    expect(() => applyConnectorUpdate(xml, xml.root, { beginMarker: value as never })).toThrow();
    expect(() => applyConnectorUpdate(xml, xml.root, { endMarker: value as never })).toThrow();
  }
});

it("exposes the same markers through the Connector model", () => {
  const connector = new Connector(parse(createConnectorXml(1, coordinates)));
  expect(connector.begin_marker).toBe("none");
  connector.end_marker = "triangle";
  connector.begin_marker = "oval";
  connector.begin_x = connector.end_x;
  expect(connector.begin_marker).toBe("oval");
  expect(connector.end_marker).toBe("triangle");
});

it("repairs reversed marker element order in imported connectors", () => {
  const xml = parse(
    createConnectorXml(1, coordinates).replace(
      "</p:spPr>",
      '<a:ln><a:tailEnd type="none"/><a:headEnd type="triangle" w="med" len="med"/></a:ln></p:spPr>'
    )
  );
  const updated = applyConnectorUpdate(xml, xml.root, {
    beginMarker: "none",
    endMarker: "triangle"
  });
  expect(readConnector(updated.root)).toMatchObject({ beginMarker: "none", endMarker: "triangle" });
  const markup = updated.markup(updated.root, true);
  expect(markup.indexOf("<a:headEnd")).toBeLessThan(markup.indexOf("<a:tailEnd"));
});
