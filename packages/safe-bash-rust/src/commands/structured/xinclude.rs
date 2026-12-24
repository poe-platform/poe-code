use super::xml::{Element, Node, Parser};
use crate::ExecutionBudget;
use crate::vfs::fuse::FuseFileSystem;
use crate::vfs::path::{absolute_operand, normalize_posix_path};

const NAMESPACE: &str = "http://www.w3.org/2001/XInclude";

fn attribute<'a>(element: &'a Element, name: &str) -> Option<&'a str> {
    element
        .attrs
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.as_str())
}

fn is_include(element: &Element, name: &str) -> bool {
    element.namespace == NAMESPACE && element.tag.rsplit(':').next() == Some(name)
}

fn local_path(base: &str, href: &str) -> Result<String, String> {
    if href.is_empty() {
        return Ok(base.to_owned());
    }
    if href.starts_with("//")
        || href.split('/').next().unwrap_or("").contains(':')
        || href.contains(['#', '?', '\0'])
    {
        return Err("XInclude requires a local virtual path".into());
    }
    let directory = base.rsplit_once('/').map_or("/", |(dir, _)| dir);
    Ok(absolute_operand(directory, href))
}

pub(super) fn expand(
    nodes: &mut Vec<Node>,
    base: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    remaining: &mut usize,
    active: &mut Vec<String>,
) -> Result<(), String> {
    // Ordinary XML nesting is iterative; only nested includes consume recursion depth.
    let mut pending = vec![(nodes, base.to_owned(), String::new())];
    while let Some((nodes, base, namespace)) = pending.pop() {
        let mut descendants = Vec::new();
        for node in std::mem::take(nodes) {
            budget.tick_iteration()?;
            let Node::Element(mut element) = node else {
                nodes.push(node);
                continue;
            };
            let mut base = attribute(&element, "xml:base")
                .map(|href| local_path(&base, href))
                .transpose()?
                .unwrap_or_else(|| base.clone());
            if !is_include(&element, "include") {
                let namespace = attribute(&element, "xmlns")
                    .unwrap_or(&namespace)
                    .to_owned();
                descendants.push((nodes.len(), base, namespace));
                nodes.push(Node::Element(element));
                continue;
            }
            let parse = attribute(&element, "parse").unwrap_or("xml");
            if !matches!(parse, "xml" | "text") {
                return Err("XInclude parse must be xml or text".into());
            }
            if attribute(&element, "xpointer").is_some() {
                return Err("XInclude XPointer is not supported".into());
            }
            if parse == "text"
                && attribute(&element, "encoding")
                    .is_some_and(|encoding| !encoding.eq_ignore_ascii_case("UTF-8"))
            {
                return Err("XInclude text encoding must be UTF-8".into());
            }
            let href = attribute(&element, "href").unwrap_or("");
            let mut included_path = None;
            let loaded = (|| {
                if href.is_empty() {
                    return Err("XInclude requires a nonempty href".into());
                }
                let path = local_path(&base, href)?;
                if parse == "xml" && active.contains(&normalize_posix_path(&path)) {
                    return Err(format!("XInclude cycle at '{path}'"));
                }
                let mut parser = Parser::new(Some("UTF-8"), None, true);
                let mut text = String::new();
                super::read_utf8_source(
                    fs,
                    budget,
                    Some((&path, (*remaining).clamp(1, 65536))),
                    remaining,
                    |chunk| {
                        if parse == "xml" {
                            parser.feed(chunk)
                        } else {
                            text.push_str(chunk);
                            Ok(())
                        }
                    },
                    |_| unreachable!(),
                )?;
                let mut included = if parse == "xml" {
                    let mut document = parser.finish()?;
                    document.nodes.retain(|node| !matches!(node, Node::Markup(markup) if markup.starts_with("<!DOCTYPE")));
                    document.nodes
                } else {
                    if !text.chars().all(|c| matches!(c, '\t' | '\n' | '\r' | ' '..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'..)) {
                        return Err("XInclude text contains an invalid XML character".into());
                    }
                    vec![Node::Text(text, None)]
                };
                // The included document must not acquire the parent's default namespace.
                if !namespace.is_empty() {
                    for node in &mut included {
                        if let Node::Element(root) = node
                            && attribute(root, "xmlns").is_none()
                        {
                            root.attrs.push(("xmlns".into(), String::new()));
                        }
                    }
                }
                included_path = Some(path);
                Ok(included)
            })();
            budget.check_cancelled()?;
            let mut included = match loaded {
                Ok(included) => included,
                Err(error) => {
                    let mut bindings: Vec<_> = element
                        .attrs
                        .iter()
                        .filter(|(key, _)| key == "xmlns" || key.starts_with("xmlns:"))
                        .cloned()
                        .collect();
                    let mut fallbacks = element.children.iter_mut().filter_map(|node| match node {
                        Node::Element(fallback) if is_include(fallback, "fallback") => {
                            Some(fallback)
                        }
                        _ => None,
                    });
                    let Some(fallback) = fallbacks.next() else {
                        return Err(error);
                    };
                    if let Some(href) = attribute(fallback, "xml:base") {
                        base = local_path(&base, href)?;
                    }
                    for (key, value) in &fallback.attrs {
                        if key == "xmlns" || key.starts_with("xmlns:") {
                            bindings.retain(|(name, _)| name != key);
                            bindings.push((key.clone(), value.clone()));
                        }
                    }
                    let mut children = std::mem::take(&mut fallback.children);
                    for node in &mut children {
                        if let Node::Element(child) = node {
                            for (key, value) in &bindings {
                                if attribute(child, key).is_none() {
                                    child.attrs.push((key.clone(), value.clone()));
                                }
                            }
                        }
                    }
                    if fallbacks.next().is_some() {
                        return Err("XInclude has multiple fallbacks".into());
                    }
                    children
                }
            };
            budget.enter_recursion()?;
            if let Some(path) = &included_path {
                active.push(normalize_posix_path(path));
            }
            let result = expand(
                &mut included,
                included_path.as_deref().unwrap_or(&base),
                fs,
                budget,
                remaining,
                active,
            );
            if included_path.is_some() {
                active.pop();
            }
            budget.leave_recursion();
            result?;
            nodes.extend(included);
        }
        let mut descendants = descendants.into_iter().peekable();
        for (index, node) in nodes.iter_mut().enumerate() {
            if descendants.peek().is_some_and(|(i, _, _)| *i == index) {
                let (_, base, namespace) = descendants.next().unwrap();
                if let Node::Element(element) = node {
                    pending.push((&mut element.children, base, namespace));
                }
            }
        }
    }
    Ok(())
}
