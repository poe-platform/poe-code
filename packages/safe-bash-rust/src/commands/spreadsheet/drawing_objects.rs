//! Independent chart objects preserve their DrawingML context while clients
//! store their definitions and anchors under stable collaborative identities.
use super::*;

impl WorksheetDrawing {
    /// Split in drawing order. Each result has one anchor and one chart part,
    /// with the original root attributes and namespace context. A drawing with
    /// one object is returned verbatim. Shared chart parts become independent.
    pub fn chart_objects(&self, work: &mut usize) -> Result<Vec<Self>, String> {
        self.validate(work)?;
        let nodes = parse(&self.xml, work)?;
        let drawing = root(&nodes)?;
        let anchors: Vec<_> = drawing
            .children
            .iter()
            .enumerate()
            .filter_map(|(position, n)| match n {
                Node::Element(anchor) => Some((position, anchor)),
                _ => None,
            })
            .collect();
        if anchors.len() == 1 {
            pay(
                work,
                self.xml.len() + self.charts.values().map(String::len).sum::<usize>(),
            )?;
            return Ok(vec![self.clone()]);
        }
        let mut objects = Vec::new();
        for (index, (position, anchor)) in anchors.into_iter().enumerate() {
            let frame = child(anchor, "graphicFrame").ok_or("Missing chart frame")?;
            let graphic = child(frame, "graphic").ok_or("Missing chart graphic")?;
            let data = child(graphic, "graphicData").ok_or("Missing chart data")?;
            let chart = child(data, "chart").ok_or("Missing chart reference")?;
            let (_, id) =
                relationship_attribute(chart, &[drawing, anchor, frame, graphic, data, chart])
                    .ok_or("Missing chart relationship")?;
            let definition = self.charts.get(id).ok_or("Missing chart definition")?;
            pay(work, self.xml.len() + definition.len())?;
            // Retain comments/processing instructions once, in the first object.
            let isolated = Element {
                tag: drawing.tag.clone(),
                namespace: drawing.namespace.clone(),
                attrs: drawing.attrs.clone(),
                self_closing: false,
                children: drawing
                    .children
                    .iter()
                    .enumerate()
                    .filter(|(i, n)| *i == position || index == 0 && !matches!(n, Node::Element(_)))
                    .map(|(_, n)| n.clone())
                    .collect(),
            };
            let mut isolated_nodes = if index == 0 {
                nodes
                    .iter()
                    .filter(|n| !matches!(n, Node::Element(_)))
                    .cloned()
                    .collect::<Vec<_>>()
            } else {
                Vec::new()
            };
            isolated_nodes.push(Node::Element(isolated));
            objects.push(Self {
                xml: serialize(&isolated_nodes, work)?,
                charts: [(id.to_owned(), definition.clone())].into(),
                related: self.related.get(id).map(|parts| (id.to_owned(), parts.clone())).into_iter().collect(),
            });
        }
        Ok(objects)
    }

    /// Compose independently edited objects in the supplied stacking order.
    /// Each key becomes that object's relationship ID. Inherited namespace and
    /// compatibility attributes move onto its anchor, so colliding prefixes in
    /// different source drawings retain their original meanings.
    pub fn from_chart_objects(objects: &[(&str, &Self)], work: &mut usize) -> Result<Self, String> {
        let mut drawing = Element {
            tag: "xdr:wsDr".into(),
            namespace: DRAWING.into(),
            attrs: vec![("xmlns:xdr".into(), DRAWING.into())],
            children: Vec::new(),
            self_closing: false,
        };
        let mut outside = Vec::new();
        let mut definitions = BTreeMap::new();
        let mut related = BTreeMap::new();
        for (index, &(id, source)) in objects.iter().enumerate() {
            pay(work, id.len())?;
            // Relationship IDs are XML NCNames, including Unicode names.
            // Reuse the XML parser's name rules and reject injected markup.
            let name = parse(&format!("<{id}/>"), work)?;
            if id.is_empty()
                || id.contains(':')
                || !matches!(
                    name.as_slice(), [Node::Element(element)] if element.tag == id
                        && element.attrs.is_empty() && element.children.is_empty()
                )
            {
                return Err("Invalid chart object identity".into());
            }
            if definitions.contains_key(id) {
                return Err("Duplicate chart object identity".into());
            }
            source.validate(work)?;
            let nodes = parse(&source.xml, work)?;
            let root = root(&nodes)?;
            let mut anchors = root.children.iter().filter_map(|n| match n {
                Node::Element(e) => Some(e),
                _ => None,
            });
            let anchor = anchors.next().ok_or("Missing chart object anchor")?;
            if anchors.next().is_some() || source.charts.len() != 1 {
                return Err("Expected one chart per object".into());
            }
            let frame = child(anchor, "graphicFrame").ok_or("Missing chart frame")?;
            let graphic = child(frame, "graphic").ok_or("Missing chart graphic")?;
            let data = child(graphic, "graphicData").ok_or("Missing chart data")?;
            let chart = child(data, "chart").ok_or("Missing chart reference")?;
            let (attribute, old_id) =
                relationship_attribute(chart, &[root, anchor, frame, graphic, data, chart])
                    .ok_or("Missing chart relationship")?;
            let definition = source
                .charts
                .get(old_id)
                .ok_or("Missing chart definition")?;
            pay(work, source.xml.len() + definition.len() + id.len())?;
            if objects.len() == 1 && id == old_id {
                return Ok(source.clone());
            }
            outside.extend(
                nodes
                    .iter()
                    .filter(|n| !matches!(n, Node::Element(_)))
                    .cloned(),
            );
            let mut nodes = root.children.clone();
            for node in &mut nodes {
                let Node::Element(anchor) = node else {
                    continue;
                };
                for (key, value) in &root.attrs {
                    if !anchor.attrs.iter().any(|(existing, _)| existing == key) {
                        anchor.attrs.push((key.clone(), value.clone()));
                    }
                }
                visit(std::slice::from_mut(node), |element| {
                    if element.namespace == CHART && local(element) == "chart" {
                        element
                            .attrs
                            .iter_mut()
                            .find(|(key, _)| key == attribute)
                            .ok_or("Missing chart relationship")?
                            .1 = id.to_owned();
                    } else if element.namespace == DRAWING && local(element) == "cNvPr" {
                        let number = (index + 1).to_string();
                        if let Some((_, value)) =
                            element.attrs.iter_mut().find(|(key, _)| key == "id")
                        {
                            *value = number;
                        } else {
                            element.attrs.push(("id".into(), number));
                        }
                    }
                    Ok(())
                })?;
            }
            drawing.children.extend(nodes);
            definitions.insert(id.to_owned(), definition.clone());
            if let Some(parts) = source.related.get(old_id) {
                related.insert(id.to_owned(), parts.clone());
            }
        }
        outside.push(Node::Element(drawing));
        let result = Self {
            xml: serialize(&outside, work)?,
            charts: definitions,
            related,
        };
        result.validate(work)?;
        Ok(result)
    }
}
