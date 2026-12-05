//! Compose new chart records with a retained package only when exporting Excel.
use super::super::{WorksheetDrawing, drawings};
use super::*;
const REL: &str = "http://schemas.openxmlformats.org/package/2006/relationships";

impl Drawing {
    pub(in crate::commands::spreadsheet) fn with_charts(
        &self,
        charts: &WorksheetDrawing,
        work: &mut usize,
    ) -> Result<Self, String> {
        let mut result = self.clone();
        let (_, bytes) = self.parts.get(&self.root).ok_or("Missing drawing root")?;
        let mut nodes = drawings::parse(&office_xml::decode(bytes)?, work)?;
        let mut number = drawings::walk(&nodes)
            .filter(|e| {
                e.namespace == drawings::DRAWING && e.tag.rsplit(':').next() == Some("cNvPr")
            })
            .filter_map(|e| attr(e, "id").and_then(|s| s.parse::<u32>().ok()))
            .max()
            .unwrap_or(0);
        let rel_name = rel_path(&self.root);
        let mut relationships = if let Some((_, bytes)) = self.parts.get(&rel_name) {
            drawings::parse(&office_xml::decode(bytes)?, work)?
        } else {
            drawings::parse(&format!(r#"<Relationships xmlns="{REL}"/>"#), work)?
        };
        let mut used: BTreeSet<_> = drawings::walk(&relationships)
            .filter_map(|e| attr(e, "Id").map(str::to_owned))
            .collect();
        let objects = charts.chart_objects(work)?;
        let mut sequence = 0usize;
        for chart in objects {
            let (id, path) = loop {
                *work = work.checked_sub(128).ok_or("Drawing exceeds its limit")?;
                sequence = sequence.checked_add(1).ok_or("Too many drawing objects")?;
                let id = format!("addedChart{sequence}");
                let directory = self.root.rsplit_once('/').map_or("", |(d, _)| d);
                let path = format!("{directory}/added-chart-{sequence}.xml");
                if !used.contains(&id) && !result.parts.contains_key(&path) {
                    break (id, path);
                }
            };
            used.insert(id.clone());
            let chart = WorksheetDrawing::from_chart_objects(&[(&id, &chart)], work)?;
            let chart_nodes = drawings::parse(&chart.xml, work)?;
            let source_root = chart_nodes
                .iter()
                .find_map(|n| {
                    if let Node::Element(e) = n {
                        Some(e)
                    } else {
                        None
                    }
                })
                .ok_or("Missing chart root")?;
            let mut anchors = source_root.children.clone();
            for node in &mut anchors {
                let Node::Element(anchor) = node else {
                    continue;
                };
                for (key, value) in &source_root.attrs {
                    if !anchor.attrs.iter().any(|(k, _)| k == key) {
                        anchor.attrs.push((key.clone(), value.clone()));
                    }
                }
                drawings::visit(std::slice::from_mut(node), |element| {
                    if element.namespace == drawings::DRAWING
                        && element.tag.rsplit(':').next() == Some("cNvPr")
                    {
                        number = number
                            .checked_add(1)
                            .ok_or("Too many drawing identifiers")?;
                        let id = element
                            .attrs
                            .iter_mut()
                            .find(|(key, _)| key == "id")
                            .ok_or("Missing drawing identifier")?;
                        id.1 = number.to_string();
                    }
                    Ok(())
                })?;
            }
            let root = nodes
                .iter_mut()
                .find_map(|n| {
                    if let Node::Element(e) = n {
                        Some(e)
                    } else {
                        None
                    }
                })
                .ok_or("Missing drawing root")?;
            let position=root.children.iter().position(|n|matches!(n,Node::Element(e) if e.namespace==drawings::DRAWING && e.tag.rsplit(':').next()==Some("extLst"))).unwrap_or(root.children.len());
            root.children.splice(position..position, anchors);
            root.self_closing = false;
            let rel_root = relationships
                .iter_mut()
                .find_map(|n| {
                    if let Node::Element(e) = n {
                        Some(e)
                    } else {
                        None
                    }
                })
                .ok_or("Missing drawing relationships")?;
            let tag = rel_root
                .tag
                .rsplit_once(':')
                .map_or("Relationship".into(), |(prefix, _)| {
                    format!("{prefix}:Relationship")
                });
            rel_root.children.push(Node::Element(Element {
                tag,
                namespace: REL.into(),
                attrs: vec![
                    ("Id".into(), id.clone()),
                    (
                        "Type".into(),
                        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart"
                            .into(),
                    ),
                    ("Target".into(), format!("/{path}")),
                ],
                children: Vec::new(),
                self_closing: true,
            }));
            rel_root.self_closing = false;
            let content = chart.charts.get(&id).ok_or("Missing appended chart")?;
            *work = work
                .checked_sub(content.len() + path.len() + 256)
                .ok_or("Drawing exceeds its limit")?;
            // The chart writer has already refreshed this independent record's
            // cache. Authored XML and binary buffers stay in their original graph.
            if let Some(related) = chart.related.get(&id) {
                for (name, kind, bytes) in related.export(content, &path, work)? {
                    if result.parts.insert(name, (kind, Arc::new(bytes))).is_some() {
                        return Err("Duplicate appended chart dependency".into());
                    }
                }
            } else {
                result.parts.insert(path, (
                    "application/vnd.openxmlformats-officedocument.drawingml.chart+xml".into(),
                    Arc::new(content.as_bytes().to_vec()),
                ));
            }
        }
        let source = drawings::serialize(&nodes, work)?;
        result
            .parts
            .get_mut(&self.root)
            .ok_or("Missing drawing root")?
            .1 = Arc::new(source.into_bytes());
        let source = drawings::serialize(&relationships, work)?;
        result.parts.insert(
            rel_name,
            (
                "application/vnd.openxmlformats-package.relationships+xml".into(),
                Arc::new(source.into_bytes()),
            ),
        );
        Ok(result)
    }
}
