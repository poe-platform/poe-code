//! Chart dependencies share the drawing package codec and relationship writer.
//! The editable chart XML stays in WorksheetDrawing, never duplicated in JSON.
use super::super::Drawing;
use mcp_protocol_rust::json::Value as Json;
use std::{collections::BTreeMap, sync::Arc};

#[derive(Clone)]
pub struct ChartRelatedParts(Drawing);

impl ChartRelatedParts {
    pub(super) fn read(
        entries: &BTreeMap<String, Vec<u8>>,
        path: &str,
        work: &mut usize,
    ) -> Result<Self, String> {
        let mut graph = Drawing {
            root: path.trim_start_matches('/').to_owned(),
            parts: BTreeMap::new(),
        };
        graph.read_parts(entries, vec![graph.root.clone()], work)?;
        graph.parts.remove(&graph.root);
        Ok(Self(graph))
    }

    pub fn to_json(&self) -> Json {
        self.0.json()
    }

    pub fn from_json(value: &Json) -> Result<Self, String> {
        let graph = Drawing::decode_json(value)?;
        if graph.parts.contains_key(&graph.root) {
            return Err("Chart dependency graph duplicates chart XML".into());
        }
        let result = Self(graph);
        result.validate("")?;
        Ok(result)
    }

    fn with_source(&self, source: &str) -> Drawing {
        let mut graph = self.0.clone();
        graph.parts.insert(
            graph.root.clone(),
            (
                "application/vnd.openxmlformats-officedocument.drawingml.chart+xml".into(),
                Arc::new(source.as_bytes().to_vec()),
            ),
        );
        graph
    }

    pub(super) fn validate(&self, source: &str) -> Result<(), String> {
        // The caller validates chartSpace itself. Use a well-formed placeholder
        // when decoding the dependency graph independently of its chart record.
        self.with_source(if source.is_empty() {
            "<chart/>"
        } else {
            source
        })
        .validate_parts()
    }

    pub(in crate::commands::spreadsheet) fn export(
        &self,
        source: &str,
        path: &str,
        work: &mut usize,
    ) -> Result<Vec<(String, String, Vec<u8>)>, String> {
        let graph = self.with_source(source);
        let (_, parts) = graph.export_at(&format!("{path}-parts"), Some(path), work)?;
        Ok(parts)
    }
}
