//! Image hydration changes render data, never authored JSON or calculation state.
use super::{DrawingImage, FormulaImage, Spreadsheet, Value};
use std::{collections::BTreeMap, sync::Arc};
impl Spreadsheet {
    /// Supply or remove one validated host-owned image. References and spilled
    /// results update together without recalculating volatile formulas. A limit
    /// failure leaves every existing image untouched. No file or network I/O.
    pub fn resolve_image_resource(
        &mut self,
        id: &str,
        image: Option<&DrawingImage>,
        limit: usize,
    ) -> Result<(), String> {
        let error = "Cell image hydration exceeds its limit";
        let count = self
            .sheets
            .iter()
            .fold(0usize, |n, s| n.saturating_add(s.cells.len()))
            .saturating_add(self.spills.values.len())
            .saturating_add(self.spills.images.len());
        let mut work = limit.checked_sub(count.saturating_mul(32)).ok_or(error)?;
        work = work.checked_sub(id.len()).ok_or(error)?;
        FormulaImage::from_resource(id, "")?;
        let mut updates = BTreeMap::new();
        let mut resolved: Option<Arc<str>> = None;
        let mut prepare = |value: &Arc<FormulaImage>| -> Result<(), String> {
            work = work.checked_sub(value.source.len()).ok_or(error)?;
            if value.resource_id() != Some(id) {
                return Ok(());
            }
            let key = Arc::as_ptr(value) as usize;
            if updates.contains_key(&key) {
                return Ok(());
            }
            if resolved.is_none()
                && let Some(image) = image
            {
                work = work
                    .checked_sub(image.bytes().len().saturating_mul(4).saturating_add(128))
                    .ok_or(error)?;
                resolved = Some(Arc::from(format!(
                    "data:{};base64,{}",
                    image.content_type(),
                    crate::commands::archive::base64_encode(image.bytes())
                )));
            }
            work = work
                .checked_sub(
                    value
                        .source
                        .len()
                        .saturating_add(value.alt_text.len())
                        .saturating_add(256),
                )
                .ok_or(error)?;
            let mut next = value.as_ref().clone();
            next.resolved = resolved.clone();
            updates.insert(key, Arc::new(next));
            Ok(())
        };
        for value in self
            .sheets
            .iter()
            .flat_map(|s| s.cells.values())
            .filter_map(|c| c.value.as_ref())
            .chain(self.spills.values.values())
        {
            if let Value::Image(value) = value {
                prepare(value)?;
            }
        }
        for value in self.spills.images.values() {
            prepare(value)?;
        }
        let apply = |value: &mut Arc<FormulaImage>| {
            if let Some(next) = updates.get(&(Arc::as_ptr(value) as usize)) {
                *value = next.clone();
            }
        };
        for value in self
            .sheets
            .iter_mut()
            .flat_map(|s| s.cells.values_mut())
            .filter_map(|c| c.value.as_mut())
            .chain(self.spills.values.values_mut())
        {
            if let Value::Image(value) = value {
                apply(value);
            }
        }
        for value in self.spills.images.values_mut() {
            apply(value);
        }
        Ok(())
    }
}
