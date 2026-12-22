use super::*;

impl CompiledSchema {
    pub fn apply_defaults(
        &self,
        value: Option<Value>,
        options: ValidationOptions<'_>,
    ) -> Result<Option<Value>, String> {
        let mut remaining = DEFAULT_MAX_EVALUATIONS;
        Defaults {
            graph: self,
            evaluator: evaluate::Evaluator {
                graph: self,
                active: HashSet::new(),
                remaining: options.remaining_evaluations.unwrap_or(&mut remaining),
                dynamic_scope: Vec::new(),
                formats: options.formats,
            },
            scope: Vec::new(),
            ancestors: Vec::new(),
            active: HashSet::new(),
        }
        .visit(0, value, &[])
    }
}

struct Defaults<'a, 'formats> {
    graph: &'a CompiledSchema,
    evaluator: evaluate::Evaluator<'a, 'formats>,
    scope: Vec<usize>,
    ancestors: Vec<usize>,
    active: HashSet<(usize, Vec<Vec<u16>>)>,
}

impl Defaults<'_, '_> {
    fn visit(
        &mut self,
        id: usize,
        mut value: Option<Value>,
        path: &[Vec<u16>],
    ) -> Result<Option<Value>, String> {
        self.evaluator.consume()?;
        let node = &self.graph.nodes[id];
        if !matches!(node.schema, Value::Object(_)) {
            return Ok(value);
        }
        if self.ancestors.len() >= 256 {
            return Err("JSON Schema default nesting limit exceeded".into());
        }
        let pair = (id, path.to_vec());
        if !self.active.insert(pair.clone()) {
            return Ok(value);
        }
        let ignores_siblings = node.dialect == Dialect::Draft7 && node.reference.is_some();
        if !ignores_siblings
            && value.is_none()
            && let Some(default) = node.schema.get("default")
        {
            if self.ancestors.contains(&id) {
                self.active.remove(&pair);
                return Ok(value);
            }
            value = Some(default.clone());
        }
        let pushed = self
            .scope
            .last()
            .is_none_or(|root| self.graph.nodes[*root].resource_uri != node.resource_uri);
        if pushed {
            self.scope.push(node.resource_root);
        }
        self.ancestors.push(id);
        for target in self.graph.reference_targets(node, &self.scope) {
            value = self.visit(target, value, path)?;
        }
        if !ignores_siblings {
            value = self.populate(node, value, path)?;
        }
        self.ancestors.pop();
        if pushed {
            self.scope.pop();
        }
        self.active.remove(&pair);
        Ok(value)
    }

    fn child(
        &mut self,
        node: &Node,
        key: &[u16],
        value: Option<Value>,
        path: &[Vec<u16>],
    ) -> Result<Option<Value>, String> {
        match node.children.get(key) {
            Some(id) => self.visit(*id, value, path),
            None => Ok(value),
        }
    }

    fn populate(
        &mut self,
        node: &Node,
        mut value: Option<Value>,
        path: &[Vec<u16>],
    ) -> Result<Option<Value>, String> {
        let schema = &node.schema;
        if let (Some(Value::Object(properties)), Some(Value::Object(entries))) =
            (schema.get("properties"), &mut value)
        {
            for (name, _) in properties {
                let index = entries.iter().position(|(key, _)| key == name);
                let current = index.map(|index| entries[index].1.clone());
                let mut child_path = path.to_vec();
                child_path.push(name.clone());
                if let Some(populated) =
                    self.child(node, &child_key("properties", name), current, &child_path)?
                {
                    match index {
                        Some(index) => entries[index].1 = populated,
                        None => entries.push((name.clone(), populated)),
                    }
                }
            }
        }
        if let Some(Value::Array(items)) = &mut value {
            let tuple = match (schema.get("prefixItems"), schema.get("items")) {
                (Some(Value::Array(items)), _) => Some(("prefixItems", items.len())),
                (_, Some(Value::Array(items))) => Some(("items", items.len())),
                _ => None,
            };
            for (index, item) in items.iter_mut().enumerate() {
                let key = match tuple {
                    Some((keyword, count)) if index < count => {
                        child_key(keyword, &units(&index.to_string()))
                    }
                    Some(("items", _)) => units("additionalItems"),
                    _ => units("items"),
                };
                let mut child_path = path.to_vec();
                child_path.push(units(&index.to_string()));
                *item = self
                    .child(node, &key, Some(item.clone()), &child_path)?
                    .expect("existing array item");
            }
        }
        if let Some(Value::Array(branches)) = schema.get("allOf") {
            for index in 0..branches.len() {
                value = self.child(
                    node,
                    &child_key("allOf", &units(&index.to_string())),
                    value,
                    path,
                )?;
            }
        }
        for keyword in ["oneOf", "anyOf"] {
            if let Some(Value::Array(branches)) = schema.get(keyword) {
                let mut successful = Vec::new();
                for index in 0..branches.len() {
                    let target = node.children[&child_key(keyword, &units(&index.to_string()))];
                    let candidate = self.visit(target, value.clone(), path)?;
                    if let Some(candidate) = candidate
                        && self
                            .evaluator
                            .evaluate(target, &candidate, &[], 0)?
                            .issues
                            .is_empty()
                    {
                        successful.push(candidate);
                    }
                }
                if successful.len() == 1
                    || (keyword == "anyOf"
                        && !successful.is_empty()
                        && successful
                            .iter()
                            .all(|candidate| equal(candidate, &successful[0])))
                {
                    value = successful.into_iter().next();
                }
            }
        }
        if let Some(condition) = node.children.get(&units("if"))
            && let Some(current) = &value
        {
            let valid = self
                .evaluator
                .evaluate(*condition, current, &[], 0)?
                .issues
                .is_empty();
            value = self.child(
                node,
                &units(if valid { "then" } else { "else" }),
                value,
                path,
            )?;
        }
        for keyword in ["dependentSchemas", "dependencies"] {
            if let Some(Value::Object(dependencies)) = schema.get(keyword) {
                for (name, _) in dependencies {
                    if let Some(Value::Object(entries)) = &value
                        && entries.iter().any(|(key, _)| key == name)
                    {
                        value = self.child(node, &child_key(keyword, name), value, path)?;
                    }
                }
            }
        }
        Ok(value)
    }
}
