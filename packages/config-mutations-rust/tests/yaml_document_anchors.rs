use config_mutations_rust::yaml::document::{Kind, scan};

#[test]
fn syntax_nodes_retain_anchor_names_without_turning_aliases_into_definitions() {
    let source: Vec<_> = "&root\nitems: &list [1, 2]\ntext: &word 'hello'\ncopy: *list\n"
        .encode_utf16()
        .collect();
    let document = scan(&source).unwrap();
    let anchors: Vec<_> = document
        .nodes
        .iter()
        .filter_map(|node| {
            node.anchor
                .as_ref()
                .map(|name| (node.kind, String::from_utf16(name).unwrap()))
        })
        .collect();
    assert_eq!(
        anchors,
        vec![
            (Kind::Mapping, "root".into()),
            (Kind::Sequence, "list".into()),
            (Kind::Scalar, "word".into())
        ]
    );
    let alias = document
        .nodes
        .iter()
        .find(|node| node.kind == Kind::Alias)
        .unwrap();
    assert_eq!(String::from_utf16(&alias.text).unwrap(), "list");
    assert!(alias.anchor.is_none());
}
