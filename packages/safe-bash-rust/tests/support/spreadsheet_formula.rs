use office_package_rust::xml::{self, Node};
use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};

pub fn exported_formula(book: &Spreadsheet, limit: usize) -> String {
    let parts = parse_zip_archive(&book.export_xlsx(limit).unwrap()).unwrap();
    let sheet = parts
        .iter()
        .find(|part| part.name == "xl/worksheets/sheet1.xml")
        .unwrap();
    fn find(nodes: &[Node]) -> Option<String> {
        for node in nodes {
            if let Node::Element(element) = node {
                if element.tag == "f" {
                    return Some(
                        element
                            .children
                            .iter()
                            .filter_map(|node| match node {
                                Node::Text(text, _) | Node::Cdata(text) => Some(text.as_str()),
                                _ => None,
                            })
                            .collect(),
                    );
                }
                if let Some(formula) = find(&element.children) {
                    return Some(formula);
                }
            }
        }
        None
    }
    let source = String::from_utf8(sheet.content.clone()).unwrap();
    find(&xml::parse(&source, None, None).unwrap().nodes).unwrap()
}
