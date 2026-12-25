use crate::commands::structured::{
    serialize_xml_pretty,
    xml::{EncodedOutput, Escaping},
};
use office_package_rust::xml::{self, Document, Element, Node};
use std::collections::BTreeMap;
use std::fmt::Write;

pub(super) const HEADER: &[u8] = b"http://ns.adobe.com/xap/1.0/\0";
const RDF: &str = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const DC: &str = "http://purl.org/dc/elements/1.1/";
const EMPTY: &[u8] = br#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about=""/></rdf:RDF></x:xmpmeta>"#;

fn named(el: &Element, namespace: &str, local: &str) -> bool {
    el.namespace == namespace && el.tag.rsplit(':').next() == Some(local)
}

fn elements(nodes: &mut [Node]) -> impl Iterator<Item = &mut Element> {
    nodes.iter_mut().filter_map(|node| match node {
        Node::Element(el) => Some(el),
        _ => None,
    })
}

fn namespaces(el: &Element, bindings: &mut BTreeMap<String, String>) {
    for (key, value) in &el.attrs {
        if let Some(prefix) = key.strip_prefix("xmlns:") {
            bindings.insert(prefix.to_owned(), value.clone());
        }
    }
}

fn graph(doc: &mut Document) -> Result<(&mut Element, BTreeMap<String, String>), &'static str> {
    let root = elements(&mut doc.nodes).next().ok_or("Missing XMP root")?;
    let mut bindings = BTreeMap::new();
    namespaces(root, &mut bindings);
    let graph = if named(root, RDF, "RDF") {
        root
    } else if named(root, "adobe:ns:meta/", "xmpmeta") {
        let mut graphs = elements(&mut root.children).filter(|el| named(el, RDF, "RDF"));
        let graph = graphs.next().ok_or("Missing XMP RDF graph")?;
        if graphs.next().is_some() {
            return Err("Multiple XMP RDF graphs not yet supported");
        }
        graph
    } else {
        return Err("Invalid XMP RDF document");
    };
    namespaces(graph, &mut bindings);
    Ok((graph, bindings))
}

fn parse(packet: &[u8]) -> Result<Document, &'static str> {
    let text = std::str::from_utf8(packet).map_err(|_| "XMP must be UTF-8")?;
    xml::parse(text, Some("UTF-8"), None).map_err(|_| "Invalid XMP XML")
}

fn title_attribute(el: &Element, inherited: &BTreeMap<String, String>) -> Option<usize> {
    el.attrs.iter().position(|(key, _)| {
        let Some((prefix, "title")) = key.split_once(':') else {
            return false;
        };
        let declaration = format!("xmlns:{prefix}");
        el.attrs
            .iter()
            .find(|(key, _)| key == &declaration)
            .map(|(_, uri)| uri)
            .or_else(|| inherited.get(prefix))
            .is_some_and(|uri| uri == DC)
    })
}

fn text(el: &Element) -> Result<String, &'static str> {
    let mut value = String::new();
    for node in &el.children {
        match node {
            Node::Text(s, None) | Node::Cdata(s) => value.push_str(s),
            Node::Markup(_) => {}
            _ => return Err("Structured XMP title not yet supported"),
        }
    }
    Ok(value)
}

pub(super) fn title(
    packet: &[u8],
    budget: &crate::ExecutionBudget,
) -> Result<Option<String>, String> {
    let scope = budget.alloc_guard.scope();
    scope
        .reserve(packet.len().saturating_mul(64))
        .map_err(|e| budget.record_exceeded(e))?;
    for _ in packet.chunks(1024) {
        budget.tick_loop()?;
    }
    let mut doc = parse(packet)?;
    let (graph, bindings) = graph(&mut doc)?;
    for desc in elements(&mut graph.children).filter(|el| named(el, RDF, "Description")) {
        if let Some(index) = title_attribute(desc, &bindings) {
            return Ok(Some(desc.attrs[index].1.clone()));
        }
        for title in elements(&mut desc.children).filter(|el| named(el, DC, "title")) {
            if !title
                .children
                .iter()
                .any(|node| matches!(node, Node::Element(_)))
            {
                return Ok(Some(text(title)?));
            }
            for alt in elements(&mut title.children).filter(|el| named(el, RDF, "Alt")) {
                for item in elements(&mut alt.children).filter(|el| named(el, RDF, "li")) {
                    if item
                        .attrs
                        .iter()
                        .any(|(key, value)| key == "xml:lang" && value == "x-default")
                    {
                        return Ok(Some(text(item)?));
                    }
                }
            }
        }
    }
    Ok(None)
}

fn default_item(value: &str) -> Element {
    Element {
        tag: "rdf:li".into(),
        namespace: RDF.into(),
        attrs: vec![
            ("xmlns:rdf".into(), RDF.into()),
            ("xml:lang".into(), "x-default".into()),
        ],
        children: vec![Node::Text(value.into(), None)],
        self_closing: false,
    }
}

fn set_title(title: &mut Element, value: &str) -> Result<(), &'static str> {
    let mut children = elements(&mut title.children);
    if let Some(alt) = children.next() {
        if !named(alt, RDF, "Alt") || children.next().is_some() {
            return Err("Structured XMP title not yet supported");
        }
        let mut found = false;
        for item in elements(&mut alt.children) {
            if !named(item, RDF, "li") {
                return Err("Invalid XMP title alternative");
            }
            if item
                .attrs
                .iter()
                .any(|(key, value)| key == "xml:lang" && value == "x-default")
            {
                if found {
                    return Err("Duplicate XMP default title");
                }
                text(item)?;
                item.children = vec![Node::Text(value.into(), None)];
                found = true;
            }
        }
        if !found {
            alt.children.insert(0, Node::Element(default_item(value)));
        }
    } else {
        drop(children);
        title.children = vec![Node::Element(Element {
            tag: "rdf:Alt".into(),
            namespace: RDF.into(),
            attrs: vec![("xmlns:rdf".into(), RDF.into())],
            children: vec![Node::Element(default_item(value))],
            self_closing: false,
        })];
    }
    Ok(())
}

pub(super) fn edit(
    packet: Option<&[u8]>,
    value: &str,
    budget: &crate::ExecutionBudget,
) -> Result<Vec<u8>, String> {
    let packet = packet.unwrap_or(EMPTY);
    let limit = 65533 - HEADER.len();
    if value.len() > limit || packet.len() > limit {
        return Err("XMP segment too large".into());
    }
    if !value.chars().all(|c| matches!(c, '\t' | '\n' | '\r' | ' '..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'..)) {
        return Err("Invalid XMP title character".into());
    }
    budget.check_cancelled()?;
    for _ in packet.chunks(1024) {
        budget.tick_loop()?;
    }
    let scope = budget.alloc_guard.scope();
    scope
        .reserve(
            packet
                .len()
                .saturating_mul(64)
                .saturating_add(value.len() * 8 + limit),
        )
        .map_err(|e| budget.record_exceeded(e))?;
    let mut doc = parse(packet)?;
    let (graph, bindings) = graph(&mut doc)?;
    let mut found = false;
    for desc in elements(&mut graph.children).filter(|el| named(el, RDF, "Description")) {
        budget.tick_loop()?;
        if let Some(index) = title_attribute(desc, &bindings) {
            let (_, old) = desc.attrs.remove(index);
            desc.children.push(Node::Element(Element {
                tag: "dc:title".into(),
                namespace: DC.into(),
                attrs: vec![("xmlns:dc".into(), DC.into())],
                children: vec![Node::Text(old, None)],
                self_closing: false,
            }));
        }
        for title in elements(&mut desc.children).filter(|el| named(el, DC, "title")) {
            budget.tick_loop()?;
            if found {
                return Err("Duplicate XMP title".into());
            }
            found = true;
            if !value.is_empty() {
                set_title(title, value)?;
            }
        }
        if value.is_empty() {
            desc.children
                .retain(|node| !matches!(node, Node::Element(el) if named(el, DC, "title")));
        }
    }
    if !found && !value.is_empty() {
        let desc = elements(&mut graph.children)
            .find(|el| named(el, RDF, "Description"))
            .ok_or("Missing XMP RDF description")?;
        let mut title = Element {
            tag: "dc:title".into(),
            namespace: DC.into(),
            attrs: vec![("xmlns:dc".into(), DC.into())],
            children: vec![],
            self_closing: false,
        };
        set_title(&mut title, value)?;
        desc.children.push(Node::Element(title));
    }
    let mut out = EncodedOutput {
        bytes: Vec::new(),
        encoding: None,
        limit,
    };
    for node in &doc.nodes {
        budget.tick_loop()?;
        match node {
            Node::Element(el) => {
                serialize_xml_pretty(el, false, false, Escaping::Unicode, &mut out)
            }
            Node::Text(value, _) | Node::Markup(value) => out.write_str(value),
            Node::Cdata(_) => unreachable!("CDATA outside XML root"),
        }
        .map_err(|_| "XMP segment too large")?;
    }
    budget.check_cancelled()?;
    Ok(out.bytes)
}
