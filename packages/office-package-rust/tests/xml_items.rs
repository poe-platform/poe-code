use office_package_rust::xml::{Node, Parser};

#[test]
fn item_stream_discards_emitted_siblings_and_retains_namespace_scope() {
    let mut parser = Parser::new(None, None, true);
    parser.item_depth = 2;
    parser.feed("<r xmlns:p='urn:test'>").unwrap();
    for _ in 0..1000 {
        parser.feed("<p:item><child/></p:item>").unwrap();
        let items = parser.take_items();
        assert_eq!(items.len(), 1);
        let Node::Element(item) = &items[0] else {
            panic!("expected element")
        };
        assert_eq!(item.tag, "p:item");
        assert_eq!(item.namespace, "urn:test");
        assert_eq!(item.children.len(), 1);
        assert!(parser.take_items().is_empty());
    }
    parser.feed("</r>").unwrap();
    assert!(parser.finish().unwrap().nodes.is_empty());
}

#[test]
fn item_stream_retains_document_validation_after_items_are_drained() {
    for tail in ["</wrong>", "</r><other/>", "<p:unbound/>", ""] {
        let mut parser = Parser::new(None, None, true);
        parser.item_depth = 2;
        parser.feed("<r><item/>").unwrap();
        assert_eq!(parser.take_items().len(), 1);
        assert!(
            parser.feed(tail).and_then(|_| parser.finish()).is_err(),
            "{tail}"
        );
    }
}
