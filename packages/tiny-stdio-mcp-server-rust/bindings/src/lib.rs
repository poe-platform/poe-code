use mcp_protocol_rust::{
    json::{Limits, Value},
    jsonrpc::{Id, RpcError},
};
use napi::{Error, JsValue, Property, ValueType, bindgen_prelude::*};
use napi_derive::napi;
use std::{cell::RefCell, collections::HashMap, sync::Arc};
use tiny_stdio_mcp_server_rust::features::{FeatureKind, RegistrationKind};
use tiny_stdio_mcp_server_rust::{Action, Server, ServerOptions, Session};
use tiny_stdio_mcp_server_rust::{requests::RequestTracker, select_protocol};

use convert::NativeJson;
pub(crate) use mcp_protocol_rust_napi_core::convert;
mod input;
pub mod media;
mod stdio;
mod uri_template;

#[napi(ts_return_type = "{ type: 'text'; text: string } | undefined")]
pub fn convert_content_value<'env>(
    env: Env,
    source: Unknown<'env>,
    require_content: bool,
) -> Result<Either<Object<'env>, ()>> {
    use tiny_stdio_mcp_server_rust::content::{ConvertedContent, convert_value};
    // Primitive coercion is the platform intrinsic, not an object conversion:
    // it cannot invoke valueOf/toString/serialization hooks. Retain JS strings
    // directly instead of copying them through an owned UTF-16 JSON tree.
    let primitive = !require_content
        && matches!(
            source.get_type()?,
            ValueType::String | ValueType::Number | ValueType::Boolean | ValueType::Null
        );
    let text = if primitive {
        Property::new()
            .with_utf8_name("text")?
            .with_value(&source.coerce_to_string()?)
    } else {
        let value = input::read(&env, source, input::Mode::Tool)?.ok_or_else(|| {
            Error::from_reason("Tool return must be a JSON value or supported content helper")
        })?;
        match convert_value(value, require_content).map_err(Error::from_reason)? {
            ConvertedContent::Existing(_) => return Ok(Either::B(())),
            ConvertedContent::Text(units) => Property::new()
                .with_utf8_name("text")?
                .with_napi_value(&env, Utf16String::from(units))?,
        }
    };
    let mut object = Object::new(&env)?;
    object.define_properties(&[
        Property::new()
            .with_utf8_name("type")?
            .with_napi_value(&env, "text")?,
        text,
    ])?;
    Ok(Either::A(object))
}

#[napi(ts_return_type = "unknown")]
pub fn define_schema(env: Env, source: Unknown<'_>) -> Result<NativeJson> {
    let definition = input::read(&env, source, input::Mode::Json)?
        .ok_or_else(|| Error::from_reason("Schema definition must be an object"))?;
    tiny_stdio_mcp_server_rust::schema::define_schema(definition)
        .map(NativeJson)
        .map_err(Error::from_reason)
}

#[napi]
pub fn validate_protocol_value(env: Env, definition: String, source: Unknown<'_>) -> bool {
    input::read(&env, source, input::Mode::Json)
        .ok()
        .flatten()
        .is_some_and(|value| {
            tiny_stdio_mcp_server_rust::protocol::validate_definition(&definition, &value)
        })
}

#[napi(object)]
pub struct NativeServerOptions {
    pub name: Utf16String,
    pub version: Utf16String,
    pub instructions: Option<Utf16String>,
    pub support_notifications: Option<bool>,
    pub support_resource_subscriptions: Option<bool>,
    pub validate_tool_arguments: Option<bool>,
    pub max_concurrent_tool_calls: Option<f64>,
    pub max_queued_tool_calls: Option<f64>,
    pub tool_call_timeout_ms: Option<f64>,
    pub max_active_requests: Option<f64>,
    pub max_stdio_line_bytes: Option<f64>,
    pub max_pending_stdio_messages: Option<f64>,
    pub max_stdio_output_bytes: Option<f64>,
}

#[napi(object)]
#[derive(Clone)]
pub struct StdioOptions {
    pub max_line_bytes: f64,
    pub max_pending_messages: f64,
    pub max_output_bytes: f64,
}

#[napi]
pub struct NativeServer {
    state: RefCell<ServerState>,
}

struct ServerState {
    server: Server,
    sessions: HashMap<u32, Session>,
    next_session: u32,
    next_handler: u32,
    requests: RequestTracker,
    stdio: StdioOptions,
    outputs: HashMap<u64, Arc<tiny_stdio_mcp_server_rust::tool_result::ToolOutput>>,
    listens: HashMap<u64, u32>,
    invocations: HashMap<u64, (String, Value)>,
    tool_admission: tiny_stdio_mcp_server_rust::admission::ToolAdmission,
    tool_call_timeout_ms: Option<f64>,
    validate_tool_arguments: bool,
}

#[napi]
impl NativeServer {
    #[napi(constructor)]
    pub fn new(options: NativeServerOptions) -> Result<Self> {
        if options
            .tool_call_timeout_ms
            .is_some_and(|value| !value.is_finite() || value.fract() != 0.0 || value <= 0.0)
        {
            return Err(Error::from_reason(
                "toolCallTimeoutMs must be a positive integer.",
            ));
        }
        let concurrent = options.max_concurrent_tool_calls;
        let queued = options.max_queued_tool_calls;
        for (name, value, minimum) in [
            ("maxConcurrentToolCalls", concurrent, 1.0),
            ("maxQueuedToolCalls", queued, 0.0),
        ] {
            if value.is_some_and(|value| {
                !value.is_finite()
                    || value.fract() != 0.0
                    || !(minimum..=9_007_199_254_740_991.0).contains(&value)
            }) {
                return Err(Error::from_reason(format!(
                    "{name} must be a safe integer greater than or equal to {minimum}."
                )));
            }
        }
        let limit = options.max_active_requests;
        if limit.is_some_and(|limit| {
            !limit.is_finite()
                || limit.fract() != 0.0
                || !(1.0..=9_007_199_254_740_991.0).contains(&limit)
        }) {
            return Err(Error::from_reason(
                "maxActiveRequests must be a safe integer greater than or equal to 1.",
            ));
        }
        Ok(Self {
            state: RefCell::new(ServerState {
                server: Server::new(ServerOptions {
                    name: options.name.to_vec(),
                    version: options.version.to_vec(),
                    instructions: options.instructions.map(|value| value.to_vec()),
                    support_notifications: options.support_notifications != Some(false),
                    support_resource_subscriptions: options.support_resource_subscriptions
                        != Some(false),
                    validate_tool_arguments: options.validate_tool_arguments != Some(false),
                }),
                sessions: HashMap::new(),
                next_session: 0,
                next_handler: 0,
                outputs: HashMap::new(),
                listens: HashMap::new(),
                invocations: HashMap::new(),
                tool_admission: tiny_stdio_mcp_server_rust::admission::ToolAdmission::new(
                    concurrent.map(|value| value as usize),
                    queued.map(|value| value as usize),
                )
                .map_err(Error::from_reason)?,
                tool_call_timeout_ms: options.tool_call_timeout_ms,
                validate_tool_arguments: options.validate_tool_arguments != Some(false),
                requests: RequestTracker::new(limit.map(|value| value as usize))
                    .map_err(Error::from_reason)?,
                stdio: StdioOptions {
                    max_line_bytes: capacity(
                        options.max_stdio_line_bytes,
                        "maxStdioLineBytes",
                        1024.0 * 1024.0,
                    )?,
                    max_pending_messages: capacity(
                        options.max_pending_stdio_messages,
                        "maxPendingStdioMessages",
                        128.0,
                    )?,
                    max_output_bytes: capacity(
                        options.max_stdio_output_bytes,
                        "maxStdioOutputBytes",
                        1024.0 * 1024.0,
                    )?,
                },
            }),
        })
    }

    #[napi]
    pub fn create_session(&self) -> Result<u32> {
        let mut state = self.state.borrow_mut();
        let id = state
            .next_session
            .checked_add(1)
            .ok_or_else(|| Error::from_reason("Session identifier exhausted"))?;
        state.next_session = id;
        state.sessions.insert(id, Session::default());
        Ok(id)
    }

    #[napi]
    pub fn close_session(&self, id: u32) -> bool {
        if let Some(mut session) = self.state.borrow_mut().sessions.remove(&id) {
            session.close();
            true
        } else {
            false
        }
    }

    #[napi(getter)]
    pub fn session_count(&self) -> u32 {
        self.state.borrow().sessions.len() as u32
    }

    #[napi]
    pub fn can_notify(&self, id: u32, modern: bool) -> bool {
        self.state
            .borrow()
            .sessions
            .get(&id)
            .is_some_and(|session| session.can_notify(modern))
    }

    #[napi(
        ts_return_type = "{ notification: unknown; sessions: number[]; subscriptions: { session: number; notification: unknown }[] } | null"
    )]
    pub fn notification(&self, kind: String, uri: Option<Utf16String>) -> Result<NativeJson> {
        use tiny_stdio_mcp_server_rust::notifications::NotificationKind;
        let kind = match kind.as_str() {
            "tools" => NotificationKind::ToolsChanged,
            "prompts" => NotificationKind::PromptsChanged,
            "resources" => NotificationKind::ResourcesChanged,
            "resource" => NotificationKind::ResourceUpdated(
                uri.ok_or_else(|| Error::from_reason("Resource URI required"))?
                    .to_vec(),
            ),
            _ => return Err(Error::from_reason("Unknown notification kind")),
        };
        let state = self.state.borrow();
        Ok(NativeJson(
            state
                .server
                .notification(
                    kind,
                    state.sessions.iter().map(|(id, session)| (*id, session)),
                )
                .map_or(Value::Null, |notification| {
                    object([
                        ("notification", notification.value),
                        (
                            "sessions",
                            Value::Array(
                                notification
                                    .sessions
                                    .into_iter()
                                    .map(|id| Value::Number(id as f64))
                                    .collect(),
                            ),
                        ),
                        (
                            "subscriptions",
                            Value::Array(
                                notification
                                    .subscriptions
                                    .into_iter()
                                    .map(|delivery| {
                                        object([
                                            ("session", Value::Number(delivery.session as f64)),
                                            ("notification", delivery.notification),
                                        ])
                                    })
                                    .collect(),
                            ),
                        ),
                    ])
                }),
        ))
    }

    #[napi(getter)]
    pub fn stdio_options(&self) -> StdioOptions {
        self.state.borrow().stdio.clone()
    }

    #[napi(getter)]
    pub fn active_request_count(&self) -> u32 {
        self.state.borrow().requests.active_count() as u32
    }

    #[napi(getter)]
    pub fn tool_call_timeout_ms(&self) -> Option<f64> {
        self.state.borrow().tool_call_timeout_ms
    }

    #[napi]
    pub fn acquire_tool(&self, token: f64) -> Result<Option<bool>> {
        let mut state = self.state.borrow_mut();
        if !token.is_finite()
            || token.fract() != 0.0
            || !state.outputs.contains_key(&(token as u64))
        {
            return Err(Error::from_reason("Unknown tool request"));
        }
        match state.tool_admission.acquire(token as u64) {
            Ok(tiny_stdio_mcp_server_rust::admission::Admission::Running) => Ok(Some(true)),
            Ok(tiny_stdio_mcp_server_rust::admission::Admission::Queued) => Ok(Some(false)),
            Err(message) if message == "Too many queued tool calls" => Ok(None),
            Err(message) => Err(Error::from_reason(message)),
        }
    }

    #[napi]
    pub fn cancel_queued_tool(&self, token: f64) -> bool {
        self.state
            .borrow_mut()
            .tool_admission
            .cancel_queued(token as u64)
    }

    #[napi]
    pub fn release_tool(&self, token: f64) -> Option<f64> {
        self.state
            .borrow_mut()
            .tool_admission
            .release(token as u64)
            .map(|next| next as f64)
    }

    #[napi]
    pub fn finish_request(&self, token: f64) -> bool {
        if !token.is_finite()
            || token.fract() != 0.0
            || !(1.0..=9_007_199_254_740_991.0).contains(&token)
        {
            return false;
        }
        let mut state = self.state.borrow_mut();
        state.outputs.remove(&(token as u64));
        state.invocations.remove(&(token as u64));
        if let Some(id) = state.listens.remove(&(token as u64))
            && let Some(session) = state.sessions.get_mut(&id)
        {
            session.finish_subscription(token as u64);
        }
        state.requests.finish(token as u64)
    }

    #[napi]
    pub fn acknowledge_subscription(&self, id: u32, token: f64) -> bool {
        if !token.is_finite()
            || token.fract() != 0.0
            || !(1.0..=9_007_199_254_740_991.0).contains(&token)
        {
            return false;
        }
        self.state
            .borrow_mut()
            .sessions
            .get_mut(&id)
            .is_some_and(|session| session.acknowledge_subscription(token as u64))
    }

    #[napi]
    pub fn cancel_subscription(&self, id: u32, token: f64) -> bool {
        if !token.is_finite()
            || token.fract() != 0.0
            || !(1.0..=9_007_199_254_740_991.0).contains(&token)
        {
            return false;
        }
        self.state
            .borrow_mut()
            .sessions
            .get_mut(&id)
            .is_some_and(|session| session.finish_subscription(token as u64))
    }

    #[napi(ts_return_type = "unknown")]
    pub fn complete_input_required(
        &self,
        env: Env,
        source: Unknown<'_>,
        token: f64,
    ) -> Result<NativeJson> {
        // Conversion can reenter JS via proxy descriptor traps; borrow only
        // after ingress completes, and reject non-JSON requirements as RPC errors.
        let value = input::read(&env, source, input::Mode::Json);
        let invalid = || RpcError {
            code: -32603,
            message: "Invalid MCP input_required result".into(),
            data: None,
        };
        let result = match value {
            Ok(Some(value)) => {
                let state = self.state.borrow();
                match state.invocations.get(&(token as u64)) {
                    Some((method, capabilities)) => {
                        state
                            .server
                            .decorate_invocation_result(method, value, capabilities)
                    }
                    None => Err(invalid()),
                }
            }
            _ => Err(invalid()),
        };
        Ok(NativeJson(match result {
            Ok(result) => object([("result", result)]),
            Err(error) => object([("error", rpc_error_value(error))]),
        }))
    }

    #[napi(ts_return_type = "unknown")]
    pub fn complete_tool(
        &self,
        env: Env,
        source: Unknown<'_>,
        modern: bool,
        token: f64,
    ) -> Result<NativeJson, String> {
        use tiny_stdio_mcp_server_rust::tool_result::ResultError;
        let output = self
            .state
            .borrow()
            .outputs
            .get(&(token as u64))
            .cloned()
            .ok_or_else(|| {
                Error::new(
                    "GenericFailure".to_owned(),
                    "Tool invocation no longer active",
                )
            })?;
        let mode = if output.schema.is_some() {
            input::Mode::Json
        } else {
            input::Mode::Tool
        };
        let value = match input::read(&env, source, mode) {
            Ok(value) => value,
            Err(error) => {
                if error.status == napi::Status::PendingException {
                    return Err(Error::new("GenericFailure".to_owned(), error.reason));
                }
                let explicit = if source
                    .get_type()
                    .map_err(|error| Error::new("GenericFailure".to_owned(), error.reason))?
                    == ValueType::Object
                {
                    let object: Object = unsafe {
                        source.cast().map_err(|error| {
                            Error::new("GenericFailure".to_owned(), error.reason)
                        })?
                    };
                    object.has_own_property("content").unwrap_or(false)
                        && object
                            .get_named_property::<Unknown>("content")
                            .and_then(|value| value.is_array())
                            .unwrap_or(false)
                } else {
                    false
                };
                return match output.invalid_input(explicit, modern, error.reason) {
                    ResultError::Rpc(error) => {
                        Ok(NativeJson(object([("error", rpc_error_value(error))])))
                    }
                    ResultError::Content(message) => {
                        Err(Error::new("GenericFailure".to_owned(), message))
                    }
                };
            }
        };
        if modern && value.as_ref().and_then(|value| value.get("resultType")).is_some_and(|value| matches!(value, Value::String(units) if units.iter().copied().eq("input_required".encode_utf16()))) {
            return Ok(NativeJson(object([("error", rpc_error_value(RpcError { code: -32603, message: "Invalid MCP input_required result".into(), data: None }))])));
        }
        match output.normalize(value, modern) {
            Ok(result) => {
                let result = if modern {
                    match self.state.borrow().server.decorate_result(result) {
                        Ok(result) => result,
                        Err(message) => {
                            return Ok(NativeJson(object([(
                                "error",
                                rpc_error_value(RpcError {
                                    code: -32603,
                                    message,
                                    data: None,
                                }),
                            )])));
                        }
                    }
                } else {
                    result
                };
                Ok(NativeJson(object([("result", result)])))
            }
            Err(ResultError::Rpc(error)) => {
                Ok(NativeJson(object([("error", rpc_error_value(error))])))
            }
            Err(ResultError::Content(message)) => {
                Err(Error::new("GenericFailure".to_owned(), message))
            }
        }
    }

    #[napi(ts_return_type = "unknown")]
    pub fn normalize_result(
        &self,
        env: Env,
        source: Unknown<'_>,
        modern: Option<bool>,
    ) -> Result<NativeJson, String> {
        let value = input::read(&env, source, input::Mode::Tool)
            .map_err(|error| Error::new("GenericFailure".to_owned(), error.reason))?;
        if modern == Some(true) && value.as_ref().and_then(|value| value.get("resultType")).is_some_and(|value| matches!(value, Value::String(units) if units.iter().copied().eq("input_required".encode_utf16()))) {
            return Err(Error::new("InvalidMcpResult".to_owned(), "Invalid MCP input_required result"));
        }
        let value =
            tiny_stdio_mcp_server_rust::content::normalize_result(value, modern == Some(true))
                .map_err(|message| Error::new("GenericFailure".to_owned(), message))?;
        Ok(NativeJson(if modern == Some(true) {
            self.state
                .borrow()
                .server
                .decorate_result(value)
                .map_err(|message| Error::new("InvalidMcpResult".to_owned(), message))?
        } else {
            value
        }))
    }

    #[napi(ts_return_type = "{ handler: number; name: string }")]
    pub fn set_tool(&self, env: Env, definition: Unknown<'_>, replace: bool) -> Result<NativeJson> {
        // Proxy descriptor traps can reenter this addon. Finish all JS calls
        // before borrowing mutable state; the core never retains JS handles.
        let definition = input::read(&env, definition, input::Mode::Json)?
            .ok_or_else(|| Error::from_reason("Tool definition required"))?;
        let name = definition.get("name").cloned().unwrap_or(Value::Null);
        let mut state = self.state.borrow_mut();
        let id = state
            .next_handler
            .checked_add(1)
            .ok_or_else(|| Error::from_reason("Handler identifier exhausted"))?;
        state
            .server
            .set_tool(definition, id as u64, replace)
            .map_err(Error::from_reason)?;
        state.next_handler = id;
        Ok(NativeJson(object([
            ("handler", Value::Number(id as f64)),
            ("name", name),
        ])))
    }

    #[napi(ts_return_type = "{ handler: number; name: string }")]
    pub fn set_feature(
        &self,
        env: Env,
        kind: String,
        definition: Unknown<'_>,
    ) -> Result<NativeJson> {
        let kind = registration_kind(&kind)?;
        let definition = input::read(&env, definition, input::Mode::Json)?
            .ok_or_else(|| Error::from_reason("Feature definition required"))?;
        let mut state = self.state.borrow_mut();
        let id = state
            .next_handler
            .checked_add(1)
            .ok_or_else(|| Error::from_reason("Handler identifier exhausted"))?;
        let name = state
            .server
            .features
            .register(kind, definition, u64::from(id))
            .map_err(Error::from_reason)?;
        state.next_handler = id;
        Ok(NativeJson(object([
            ("handler", Value::Number(f64::from(id))),
            ("name", Value::String(name)),
        ])))
    }

    #[napi(ts_return_type = "number[]")]
    pub fn set_skills(&self, directory: bool) -> Result<NativeJson> {
        let mut state = self.state.borrow_mut();
        let last = state
            .next_handler
            .checked_add(if directory { 3 } else { 2 })
            .ok_or_else(|| Error::from_reason("Handler identifier exhausted"))?;
        let list = state.next_handler + 1;
        let get = list + 1;
        state.server.features.skills = Some((
            u64::from(list),
            u64::from(get),
            directory.then_some(u64::from(last)),
        ));
        state.next_handler = last;
        Ok(NativeJson(Value::Array(
            (list..=last)
                .map(|id| Value::Number(f64::from(id)))
                .collect(),
        )))
    }

    #[napi]
    pub fn remove_feature(&self, kind: String, name: Utf16String) -> Result<Option<f64>> {
        Ok(self
            .state
            .borrow_mut()
            .server
            .features
            .remove(registration_kind(&kind)?, &name)
            .map(|handler| handler as f64))
    }

    #[napi(ts_return_type = "unknown")]
    pub fn complete_feature(
        &self,
        env: Env,
        source: Unknown<'_>,
        modern: bool,
        kind: String,
        allow_resource_links: bool,
        request_params: Option<Unknown<'_>>,
    ) -> Result<NativeJson> {
        let kind = match kind.as_str() {
            "prompt" => FeatureKind::Prompt {
                allow_resource_links,
            },
            "resource" => FeatureKind::Resource,
            "custom" => FeatureKind::Custom,
            "skills/list" => FeatureKind::Skills {
                method: "skills/list",
            },
            "skills/get" => FeatureKind::Skills {
                method: "skills/get",
            },
            "resources/directory/read" => FeatureKind::Skills {
                method: "resources/directory/read",
            },
            _ => return Err(Error::from_reason("Unknown handler kind")),
        };
        let result = input::read(&env, source, input::Mode::Json)?;
        if let FeatureKind::Skills { method } = kind {
            let params = request_params
                .map(|params| input::read(&env, params, input::Mode::Json))
                .transpose()?
                .flatten();
            if !result.as_ref().is_some_and(|value| {
                tiny_stdio_mcp_server_rust::skills::valid_result(
                    method,
                    value,
                    params.as_ref().and_then(|params| params.get("uri")),
                )
            }) {
                return Ok(NativeJson(object([(
                    "error",
                    rpc_error_value(RpcError {
                        code: -32603,
                        message: format!("Invalid {method} result"),
                        data: None,
                    }),
                )])));
            }
        }
        let result = match tiny_stdio_mcp_server_rust::features::validate_result(kind, result) {
            Ok(result) => result,
            Err(error) => return Ok(NativeJson(object([("error", rpc_error_value(error))]))),
        };
        let result = if modern {
            let decorated = match result {
                Some(result) => {
                    if kind == FeatureKind::Resource || matches!(kind, FeatureKind::Skills { .. }) {
                        self.state.borrow().server.decorate_resource_result(result)
                    } else {
                        self.state.borrow().server.decorate_result(result)
                    }
                }
                None => Err("MCP result must be an object".into()),
            };
            match decorated {
                Ok(result) => Some(result),
                Err(message) => {
                    return Ok(NativeJson(object([(
                        "error",
                        rpc_error_value(RpcError {
                            code: -32603,
                            message,
                            data: None,
                        }),
                    )])));
                }
            }
        } else {
            result
        };
        Ok(NativeJson(Value::Object(
            result
                .into_iter()
                .map(|result| ("result".encode_utf16().collect(), result))
                .collect(),
        )))
    }

    #[napi]
    pub fn remove_tool(&self, name: Utf16String) -> bool {
        self.state.borrow_mut().server.remove_tool(&name)
    }

    #[napi(ts_return_type = "unknown")]
    pub fn dispatch(
        &self,
        env: Env,
        id: u32,
        method: String,
        source: Unknown<'_>,
        context: Option<Object<'_>>,
    ) -> Result<NativeJson> {
        if !self.state.borrow().sessions.contains_key(&id) {
            return Ok(NativeJson(object([("type", string("none"))])));
        }
        let params = input::read(&env, source, input::Mode::Request)?;
        let headers = context
            .as_ref()
            .map(|context| {
                context
                    .get_named_property::<Unknown>("parameterHeaders")
                    .and_then(|source| input::read_headers(&env, source))
            })
            .transpose()?
            .flatten();
        let request_id = context
            .map(|context| {
                context
                    .get_named_property::<Unknown>("requestId")
                    .and_then(input::read_id)
            })
            .transpose()?
            .flatten();
        self.state
            .borrow_mut()
            .dispatch(id, &method, params, request_id, headers)
            .map(NativeJson)
    }

    #[napi(ts_return_type = "unknown")]
    pub fn dispatch_line(&self, id: u32, source: Utf16String) -> Result<NativeJson> {
        use tiny_stdio_mcp_server_rust::wire::parse_line;
        self.state
            .borrow_mut()
            .dispatch_wire(id, parse_line(&source, Limits::default()))
            .map(NativeJson)
    }

    #[napi(ts_return_type = "unknown")]
    pub fn dispatch_sdk(
        &self,
        env: Env,
        id: u32,
        method: Utf16String,
        source: Unknown<'_>,
        request_id: Unknown<'_>,
    ) -> Result<NativeJson> {
        let params = input::read(&env, source, input::Mode::Request)?;
        let request_id = input::read_id(request_id)?;
        let message =
            tiny_stdio_mcp_server_rust::wire::admit(mcp_protocol_rust::jsonrpc::Request {
                id: request_id,
                method: method.to_vec(),
                params,
            });
        self.state
            .borrow_mut()
            .dispatch_wire(id, message)
            .map(NativeJson)
    }
}

impl ServerState {
    fn dispatch_wire(
        &mut self,
        id: u32,
        message: tiny_stdio_mcp_server_rust::wire::LineMessage,
    ) -> Result<Value> {
        use tiny_stdio_mcp_server_rust::wire::LineMessage;
        let (wire_id, notification, action) = match message {
            LineMessage::Ignore => (Id::Null, true, object([("type", string("none"))])),
            LineMessage::Error { id, error } => (id, false, action_value(Action::Error(error))),
            LineMessage::Dispatch(request) => {
                let notification = request.id.is_none();
                let wire_id = request.id.unwrap_or(Id::Null);
                let context_id = if matches!(wire_id, Id::Null) {
                    None
                } else {
                    Some(wire_id.clone())
                };
                let method = String::from_utf16_lossy(&request.method);
                let action = self.dispatch(id, &method, request.params, context_id, None)?;
                (wire_id, notification, action)
            }
        };
        Ok(object([
            ("id", wire_id.into_value()),
            ("isNotification", Value::Bool(notification)),
            ("action", action),
        ]))
    }
}

impl ServerState {
    fn dispatch(
        &mut self,
        id: u32,
        method: &str,
        params: Option<Value>,
        request_id: Option<mcp_protocol_rust::jsonrpc::Id>,
        headers: Option<tiny_stdio_mcp_server_rust::headers::HeaderValues>,
    ) -> Result<Value> {
        let modern = if method == "notifications/cancelled" {
            false
        } else {
            match select_protocol(method, params.as_ref()) {
                Ok(modern) => modern,
                Err(error) => return Ok(action_value(Action::Error(error))),
            }
        };
        let (action, token) = {
            let ServerState {
                server,
                sessions,
                requests,
                outputs,
                listens,
                invocations,
                ..
            } = self;
            // A descriptor trap may have closed the session during conversion.
            let Some(session) = sessions.get_mut(&id) else {
                return Ok(object([("type", string("none"))]));
            };
            if method == "notifications/cancelled" {
                let token = match params.as_ref().and_then(|params| params.get("requestId")) {
                    Some(Value::String(value)) => {
                        requests.token(id, &mcp_protocol_rust::jsonrpc::Id::String(value.clone()))
                    }
                    Some(Value::Number(value)) => {
                        requests.token(id, &mcp_protocol_rust::jsonrpc::Id::Number(*value))
                    }
                    _ => None,
                };
                return Ok(object([
                    ("type", string("cancel")),
                    (
                        "token",
                        token.map_or(Value::Null, |token| Value::Number(token as f64)),
                    ),
                ]));
            }
            let token = match requests.begin(id, request_id.clone(), modern) {
                Ok(token) => token,
                Err(error) => return Ok(action_value(Action::Error(error))),
            };
            // JS receives numeric tokens. Do not narrow to u32 or silently lose
            // identity once IEEE-754's exact-integer range is exhausted.
            if token > 9_007_199_254_740_991 {
                requests.finish(token);
                return Err(Error::from_reason("Native request identifier exhausted"));
            }
            let empty_arguments = object([]);
            let header_error = if modern && method == "tools/call" {
                headers.as_ref().and_then(|headers| {
                    let name = match params.as_ref()?.get("name")? {
                        Value::String(name) => name,
                        _ => return None,
                    };
                    let arguments = params
                        .as_ref()?
                        .get("arguments")
                        .unwrap_or(&empty_arguments);
                    if !matches!(arguments, Value::Object(_)) || !arguments.is_json_value() {
                        return None;
                    }
                    server
                        .parameter_header_contract(name)
                        .and_then(|definitions| {
                            tiny_stdio_mcp_server_rust::headers::validate_parameter_headers(
                                definitions,
                                arguments,
                                headers,
                            )
                        })
                })
            } else {
                None
            };
            let action = if let Some(message) = header_error {
                Action::Error(RpcError {
                    code: -32020,
                    message,
                    data: None,
                })
            } else if modern && method == "subscriptions/listen" {
                server.listen(
                    session,
                    token,
                    request_id,
                    params.and_then(|params| params.get("notifications").cloned()),
                )
            } else {
                server.dispatch(session, method, params)
            };
            if modern
                && let Action::Invoke { context, .. } | Action::InvokeFeature { context, .. } =
                    &action
            {
                invocations.insert(
                    token,
                    (
                        method.to_owned(),
                        context
                            .get("clientCapabilities")
                            .cloned()
                            .unwrap_or_else(|| object([])),
                    ),
                );
            }
            if let Action::Invoke { handler, .. } = &action {
                outputs.insert(
                    token,
                    server
                        .output_contract(*handler)
                        .expect("admitted tool output contract"),
                );
            } else if matches!(action, Action::Listen { .. }) {
                listens.insert(token, id);
            } else if !matches!(action, Action::InvokeFeature { .. }) {
                requests.finish(token);
            }
            (action, token)
        };
        let mut value = action_value(action);
        let original_arguments = match value.get("handlerKind") {
            Some(Value::String(kind)) if kind.iter().copied().eq("custom".encode_utf16()) => {
                Some("params")
            }
            Some(Value::String(kind))
                if kind.iter().copied().eq("tool".encode_utf16())
                    && !self.validate_tool_arguments =>
            {
                Some("arguments")
            }
            _ => None,
        };
        if let Value::Object(fields) = &mut value {
            if let Some(source) = original_arguments {
                fields.push(("originalArguments".encode_utf16().collect(), string(source)));
            }
            fields.push((
                "token".encode_utf16().collect(),
                Value::Number(token as f64),
            ));
            fields.push(("modern".encode_utf16().collect(), Value::Bool(modern)));
        }
        Ok(value)
    }
}

fn action_value(action: Action) -> Value {
    match action {
        Action::Listen { acknowledgment } => object([
            ("type", string("listen")),
            ("acknowledgment", acknowledgment),
        ]),
        Action::Reply(value) => object([("type", string("reply")), ("value", value)]),
        Action::Error(error) => {
            object([("type", string("error")), ("value", rpc_error_value(error))])
        }
        Action::NoReply => object([("type", string("none"))]),
        Action::Invoke {
            handler,
            name,
            arguments,
            context,
        } => object([
            ("type", string("invoke")),
            ("handler", Value::Number(handler as f64)),
            ("toolName", Value::String(name)),
            ("arguments", arguments),
            ("context", context),
            ("handlerKind", string("tool")),
        ]),
        Action::InvokeFeature {
            handler,
            arguments,
            context,
            kind,
        } => {
            let (label, allow_links) = match kind {
                FeatureKind::Prompt {
                    allow_resource_links,
                } => ("prompt", allow_resource_links),
                FeatureKind::Resource => ("resource", false),
                FeatureKind::Custom => ("custom", false),
                FeatureKind::Skills { method } => (method, false),
            };
            let mut fields = vec![
                ("type".encode_utf16().collect(), string("invoke")),
                (
                    "handler".encode_utf16().collect(),
                    Value::Number(handler as f64),
                ),
                ("context".encode_utf16().collect(), context),
                ("handlerKind".encode_utf16().collect(), string(label)),
                (
                    "allowResourceLinks".encode_utf16().collect(),
                    Value::Bool(allow_links),
                ),
            ];
            if let Some(arguments) = arguments {
                fields.push(("arguments".encode_utf16().collect(), arguments));
            }
            Value::Object(fields)
        }
    }
}

fn registration_kind(kind: &str) -> Result<RegistrationKind> {
    match kind {
        "prompt" => Ok(RegistrationKind::Prompt),
        "resource" => Ok(RegistrationKind::Resource),
        "resourceTemplate" => Ok(RegistrationKind::ResourceTemplate),
        "method" => Ok(RegistrationKind::Method),
        _ => Err(Error::from_reason("Unknown feature registration kind")),
    }
}

fn rpc_error_value(error: RpcError) -> Value {
    let mut fields = vec![
        (
            "code".encode_utf16().collect(),
            Value::Number(error.code as f64),
        ),
        ("message".encode_utf16().collect(), string(&error.message)),
    ];
    if let Some(data) = error.data {
        fields.push(("data".encode_utf16().collect(), data));
    }
    Value::Object(fields)
}

fn string(value: &str) -> Value {
    Value::String(value.encode_utf16().collect())
}

fn capacity(value: Option<f64>, name: &str, default: f64) -> Result<f64> {
    let value = value.unwrap_or(default);
    if !value.is_finite()
        || value.fract() != 0.0
        || !(1.0..=9_007_199_254_740_991.0).contains(&value)
    {
        return Err(Error::from_reason(format!(
            "{name} must be a safe integer greater than or equal to 1."
        )));
    }
    Ok(value)
}
fn object<const N: usize>(properties: [(&str, Value); N]) -> Value {
    Value::Object(
        properties
            .into_iter()
            .map(|(key, value)| (key.encode_utf16().collect(), value))
            .collect(),
    )
}
