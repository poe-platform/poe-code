use office_package_rust::xml::{self, Element, Node};

const SPREADSHEETML: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

fn elements<'a>(nodes: &'a [Node], name: &'a str) -> impl Iterator<Item = &'a Element> {
    nodes.iter().filter_map(move |node| match node {
        Node::Element(element)
            if element.namespace == SPREADSHEETML
                && element.tag.rsplit(':').next() == Some(name) =>
        {
            Some(element)
        }
        _ => None,
    })
}

pub fn assert_cells(source: &str, expected: &[(&str, &str, &str)]) {
    let document = xml::parse(source, None, None).unwrap();
    let worksheet = elements(&document.nodes, "worksheet").next().unwrap();
    let data = elements(&worksheet.children, "sheetData").next().unwrap();
    for &(address, kind, value) in expected {
        let cell = elements(&data.children, "row")
            .flat_map(|row| elements(&row.children, "c"))
            .find(|cell| {
                cell.attrs
                    .iter()
                    .any(|(key, val)| key == "r" && val == address)
            })
            .unwrap_or_else(|| panic!("missing cell {address}"));
        let actual_kind = cell
            .attrs
            .iter()
            .find(|(key, _)| key == "t")
            .map(|(_, val)| val.as_str())
            .unwrap_or("n");
        assert_eq!(actual_kind, kind, "{address}: cell type");
        let cached = elements(&cell.children, "v").next().unwrap();
        let text: String = cached
            .children
            .iter()
            .map(|node| match node {
                Node::Text(text, _) | Node::Cdata(text) => text.as_str(),
                _ => panic!("{address}: unexpected cached value node"),
            })
            .collect();
        if kind == "n" {
            assert_eq!(
                text.parse::<f64>().unwrap(),
                value.parse::<f64>().unwrap(),
                "{address}"
            );
        } else {
            assert_eq!(text, value, "{address}");
        }
    }
}
