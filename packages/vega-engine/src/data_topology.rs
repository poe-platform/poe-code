use super::*;
use std::collections::BTreeSet;
type Result<T> = std::result::Result<T, ReadError>;

fn validate_arcs(value: &Value, budget: &mut Budget, depth: usize) -> Result<()> {
    budget.charge(1)?;
    if depth > 128 {
        return Err("TopoJSON arcs nesting limit exceeded".into());
    }
    let Value::Array(values) = value else {
        return Err(ReadError::Ingestion("Invalid TopoJSON arcs".into()));
    };
    budget.items(values.len())?;
    budget.charge(values.len())?;
    for value in values {
        if !matches!(value, Value::Number(_)) {
            validate_arcs(value, budget, depth + 1)?;
        }
    }
    Ok(())
}

fn validate_geometry(value: &Value, budget: &mut Budget, depth: usize) -> Result<()> {
    budget.charge(1)?;
    if depth > 128 {
        return Err("TopoJSON geometry nesting limit exceeded".into());
    }
    if !matches!(value, Value::Object(_) | Value::Array(_)) {
        return Err(ReadError::Ingestion("Invalid TopoJSON geometry".into()));
    }
    if let Value::Object(fields) = value {
        budget.charge(fields.len())?;
    }
    let kind = text(get(value, "type"));
    if let Some(children) = value
        .get("geometries")
        .filter(|value| !matches!(value, Value::Null))
    {
        let Value::Array(children) = children else {
            return Err(ReadError::Ingestion("Invalid TopoJSON geometries".into()));
        };
        budget.items(children.len())?;
        for child in children {
            validate_geometry(child, budget, depth + 1)?;
        }
    } else if kind == "GeometryCollection" {
        return Err(ReadError::Ingestion("Missing TopoJSON geometries".into()));
    }
    if let Some(arcs) = value
        .get("arcs")
        .filter(|value| !matches!(value, Value::Null))
    {
        validate_arcs(arcs, budget, 0)?;
    } else if matches!(
        kind.as_str(),
        "LineString" | "MultiLineString" | "Polygon" | "MultiPolygon"
    ) {
        return Err(ReadError::Ingestion("Missing TopoJSON arcs".into()));
    }
    if value
        .get("coordinates")
        .is_some_and(|value| !matches!(value, Value::Null | Value::Array(_)))
    {
        return Err(ReadError::Ingestion("Invalid TopoJSON coordinates".into()));
    }
    Ok(())
}

struct Topology {
    arcs: Vec<Vec<Value>>,
    scale: [f64; 2],
    translate: [f64; 2],
    transformed: bool,
}
fn array(v: &Value) -> Result<&[Value]> {
    if let Value::Array(v) = v {
        Ok(v)
    } else {
        Err("Invalid TopoJSON array".into())
    }
}
impl Topology {
    fn new(value: &Value, budget: &mut Budget) -> Result<Self> {
        let transform = get(value, "transform");
        let transformed = !matches!(transform, Value::Null);
        let pair = |name: &str, default: [f64; 2]| -> Result<[f64; 2]> {
            if !transformed {
                return Ok(default);
            }
            if transform
                .get(name)
                .is_none_or(|value| matches!(value, Value::Null))
            {
                return Err(ReadError::Ingestion(format!(
                    "Missing TopoJSON transform {name}"
                )));
            }
            let v = array(get(transform, name))?;
            if v.len() != 2 {
                return Err("Invalid TopoJSON transform".into());
            }
            let p = [number(&v[0]), number(&v[1])];
            if !p.iter().all(|n| n.is_finite()) {
                return Err("Invalid TopoJSON transform".into());
            }
            Ok(p)
        };
        let mut t = Self {
            arcs: vec![],
            scale: pair("scale", [1., 1.])?,
            translate: pair("translate", [0., 0.])?,
            transformed,
        };
        let arcs = if let Some(arcs) = value
            .get("arcs")
            .filter(|value| !matches!(value, Value::Null))
        {
            array(arcs)?
        } else {
            &[]
        };
        budget.items(arcs.len())?;
        for arc in arcs {
            let mut previous = [0., 0.];
            let mut out = Vec::new();
            for coordinate in array(arc)? {
                let coordinate = array(coordinate)?;
                budget.items(coordinate.len())?;
                budget.charge(coordinate.len().saturating_add(1))?;
                let mut p = coordinate.to_vec();
                if p.len() < 2 {
                    return Err("Invalid TopoJSON coordinate".into());
                }
                let mut xy = [number(&p[0]), number(&p[1])];
                if !xy.iter().all(|n| n.is_finite()) {
                    return Err("Invalid TopoJSON coordinate".into());
                }
                if transformed {
                    for i in 0..2 {
                        previous[i] += xy[i];
                        xy[i] = previous[i] * t.scale[i] + t.translate[i]
                    }
                }
                p[0] = Value::Number(xy[0]);
                p[1] = Value::Number(xy[1]);
                out.push(Value::Array(p));
                budget.items(out.len())?
            }
            t.arcs.push(out)
        }
        Ok(t)
    }
    fn point(&self, v: &Value, budget: &mut Budget) -> Result<Value> {
        let coordinates = array(v)?;
        budget.items(coordinates.len())?;
        budget.charge(coordinates.len())?;
        let mut p = coordinates.to_vec();
        if p.len() < 2 {
            return Err("Invalid TopoJSON point".into());
        }
        if self.transformed {
            for (i, value) in p.iter_mut().enumerate().take(2) {
                *value = Value::Number(number(value) * self.scale[i] + self.translate[i])
            }
        }
        Ok(Value::Array(p))
    }
    fn arc(&self, v: &Value, budget: &mut Budget) -> Result<Vec<Value>> {
        let n = number(v);
        if !matches!(v, Value::Number(_)) {
            return Err("Unsupported TopoJSON arc reference shape".into());
        }
        if !n.is_finite() || n.fract() != 0. || n.abs() > isize::MAX as f64 {
            return Err(ReadError::Ingestion("Invalid TopoJSON arc index".into()));
        }
        let n = n as isize;
        let index = if n < 0 { !n } else { n } as usize;
        let arc = self
            .arcs
            .get(index)
            .ok_or_else(|| ReadError::Ingestion("TopoJSON arc index out of bounds".into()))?;
        budget.items(arc.len())?;
        budget.charge(arc.len())?;
        let mut arc = arc.clone();
        if n < 0 {
            arc.reverse()
        }
        Ok(arc)
    }
    fn line(&self, v: &Value, ring: bool, budget: &mut Budget) -> Result<Value> {
        let mut points = Vec::new();
        for v in array(v)? {
            let arc = self.arc(v, budget)?;
            budget.items(points.len().saturating_add(arc.len()))?;
            if !points.is_empty() {
                points.pop();
            }
            points.extend(arc)
        }
        let minimum = if ring { 4 } else { 2 };
        if let Some(first) = points.first().cloned() {
            while points.len() < minimum {
                points.push(first.clone())
            }
        }
        Ok(Value::Array(points))
    }
    fn geometry(&self, g: &Value, budget: &mut Budget, depth: usize) -> Result<Value> {
        budget.charge(1)?;
        if depth > 128 {
            return Err("TopoJSON geometry nesting limit exceeded".into());
        }
        let kind = text(get(g, "type"));
        if matches!(get(g, "type"), Value::Null) {
            return Ok(Value::Null);
        }
        let mut out = object([("type".into(), string(&kind))]);
        let coordinates = match kind.as_str() {
            "Point" => self.point(get(g, "coordinates"), budget)?,
            "MultiPoint" => Value::Array(
                array(get(g, "coordinates"))?
                    .iter()
                    .map(|p| self.point(p, budget))
                    .collect::<Result<_>>()?,
            ),
            "LineString" => self.line(get(g, "arcs"), false, budget)?,
            "MultiLineString" => Value::Array(
                array(get(g, "arcs"))?
                    .iter()
                    .map(|v| self.line(v, false, budget))
                    .collect::<Result<_>>()?,
            ),
            "Polygon" => Value::Array(
                array(get(g, "arcs"))?
                    .iter()
                    .map(|v| self.line(v, true, budget))
                    .collect::<Result<_>>()?,
            ),
            "MultiPolygon" => Value::Array(
                array(get(g, "arcs"))?
                    .iter()
                    .map(|polygon| {
                        Ok(Value::Array(
                            array(polygon)?
                                .iter()
                                .map(|v| self.line(v, true, budget))
                                .collect::<Result<_>>()?,
                        ))
                    })
                    .collect::<Result<_>>()?,
            ),
            "GeometryCollection" => {
                let children = array(get(g, "geometries"))?
                    .iter()
                    .map(|g| self.geometry(g, budget, depth + 1))
                    .collect::<Result<Vec<_>>>()?;
                set_field(&mut out, "geometries", Value::Array(children))?;
                return Ok(out);
            }
            _ => return Ok(Value::Null),
        };
        set_field(&mut out, "coordinates", coordinates)?;
        Ok(out)
    }
    fn feature(&self, g: &Value, budget: &mut Budget) -> Result<Value> {
        if let Some(properties) = g.get("properties") {
            crate::value::work(properties, budget, 0)?;
        }
        let mut out = object([
            ("type".into(), string("Feature")),
            (
                "properties".into(),
                g.get("properties").cloned().unwrap_or_else(|| object([])),
            ),
            ("geometry".into(), self.geometry(g, budget, 0)?),
        ]);
        for name in ["id", "bbox"] {
            if let Some(v) = g.get(name) {
                crate::value::work(v, budget, 0)?;
                set_field(&mut out, name, v.clone())?
            }
        }
        Ok(out)
    }
    fn mesh(&self, g: &Value, filter: &str, budget: &mut Budget) -> Result<Value> {
        let mut owners: BTreeMap<usize, BTreeSet<usize>> = BTreeMap::new();
        let mut pending = vec![g];
        let mut owner = 0;
        while let Some(g) = pending.pop() {
            budget.charge(1)?;
            if text(get(g, "type")) == "GeometryCollection" {
                pending.extend(array(get(g, "geometries"))?);
                continue;
            }
            let mut arcs = vec![get(g, "arcs")];
            while let Some(a) = arcs.pop() {
                budget.charge(1)?;
                match a {
                    Value::Array(v) => arcs.extend(v),
                    Value::Number(n) => {
                        if !n.is_finite() || n.fract() != 0. || n.abs() > isize::MAX as f64 {
                            return Err(ReadError::Ingestion("Invalid TopoJSON arc index".into()));
                        }
                        let n = *n as isize;
                        let index = if n < 0 { !n } else { n } as usize;
                        if index >= self.arcs.len() {
                            return Err(ReadError::Ingestion(
                                "TopoJSON arc index out of bounds".into(),
                            ));
                        }
                        owners.entry(index).or_default().insert(owner);
                    }
                    Value::Null => {}
                    _ => return Err("Invalid TopoJSON arcs".into()),
                }
            }
            owner += 1
        }
        let selected = owners
            .into_iter()
            .filter(|(_, owners)| match filter {
                "interior" => owners.len() > 1,
                "exterior" => owners.len() == 1,
                _ => true,
            })
            .map(|(i, _)| i)
            .collect::<Vec<_>>();
        let mut endpoints: BTreeMap<String, Vec<usize>> = BTreeMap::new();
        for i in &selected {
            let arc = &self.arcs[*i];
            if let (Some(first), Some(last)) = (arc.first(), arc.last()) {
                endpoints
                    .entry(mcp_protocol_rust::json::stringify(first))
                    .or_default()
                    .push(*i);
                endpoints
                    .entry(mcp_protocol_rust::json::stringify(last))
                    .or_default()
                    .push(*i);
            }
        }
        let mut used = BTreeSet::new();
        let mut lines = Vec::new();
        for i in selected {
            if !used.insert(i) {
                continue;
            }
            budget.charge(self.arcs[i].len())?;
            budget.items(self.arcs[i].len())?;
            let mut points = self.arcs[i].clone();
            if points.is_empty() {
                continue;
            }
            for reverse in [false, true] {
                if reverse {
                    points.reverse()
                }
                loop {
                    budget.charge(1)?;
                    let last = points.last().unwrap();
                    let candidates = endpoints.get(&mcp_protocol_rust::json::stringify(last));
                    let Some(index) = candidates
                        .and_then(|v| v.iter().find(|i| !used.contains(*i)))
                        .copied()
                    else {
                        break;
                    };
                    used.insert(index);
                    budget.charge(self.arcs[index].len())?;
                    budget.items(self.arcs[index].len())?;
                    let mut arc = self.arcs[index].clone();
                    if arc.first() != Some(last) {
                        arc.reverse()
                    }
                    budget.items(points.len().saturating_add(arc.len()))?;
                    points.extend(arc.into_iter().skip(1));
                }
                if reverse {
                    points.reverse()
                }
            }
            lines.push(Value::Array(points));
            budget.items(lines.len())?
        }
        Ok(object([
            ("type".into(), string("MultiLineString")),
            ("coordinates".into(), Value::Array(lines)),
        ]))
    }
}
pub(super) fn read(value: Value, format: &Value, budget: &mut Budget) -> Result<Vec<Value>> {
    let feature = format
        .get("feature")
        .filter(|value| crate::value::truthy(value));
    let objectname = feature
        .or_else(|| {
            format
                .get("mesh")
                .filter(|value| crate::value::truthy(value))
        })
        .ok_or_else(|| ReadError::Ingestion("Missing TopoJSON feature or mesh parameter".into()))?;
    if !matches!(objectname, Value::String(_)) {
        return Err(ReadError::Ingestion(format!(
            "TopoJSON {} must be a string",
            if feature.is_some() { "feature" } else { "mesh" }
        )));
    }
    if feature.is_none()
        && format
            .get("filter")
            .is_some_and(|value| !matches!(value, Value::Null | Value::String(_)))
    {
        return Err(ReadError::Ingestion(
            "TopoJSON filter must be a string".into(),
        ));
    }
    crate::value::work(objectname, budget, 0)?;
    let objects = get(&value, "objects");
    if let Value::Object(fields) = objects {
        budget.charge(fields.len())?;
    }
    let geometry = objects.get(&text(objectname)).ok_or_else(|| {
        ReadError::Ingestion(format!("Invalid TopoJSON object: {}", text(objectname)))
    })?;
    if let Some(arcs) = value
        .get("arcs")
        .filter(|value| !matches!(value, Value::Null))
    {
        let Value::Array(arcs) = arcs else {
            return Err(ReadError::Ingestion("Invalid TopoJSON arcs".into()));
        };
        budget.items(arcs.len())?;
        budget.charge(arcs.len())?;
        if arcs.iter().any(|arc| !matches!(arc, Value::Array(_))) {
            return Err(ReadError::Ingestion("Invalid TopoJSON arcs".into()));
        }
    }
    validate_geometry(geometry, budget, 0)?;
    let topology = Topology::new(&value, budget)?;
    if feature.is_some() {
        if text(get(geometry, "type")) == "GeometryCollection" {
            let geometries = array(get(geometry, "geometries"))?;
            budget.items(geometries.len())?;
            geometries
                .iter()
                .map(|g| topology.feature(g, budget))
                .collect()
        } else {
            Ok(vec![topology.feature(geometry, budget)?])
        }
    } else {
        Ok(vec![topology.mesh(
            geometry,
            &text(get(format, "filter")),
            budget,
        )?])
    }
}
