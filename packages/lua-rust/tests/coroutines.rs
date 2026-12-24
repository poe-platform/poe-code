use lua_rust::{Runtime, Value};

#[test]
fn recorded_pandoc_coroutine_sequence() {
    assert_eq!(Runtime::new(100_000).run("local c=coroutine.create(function()coroutine.yield('one');return 'two'end); local a,b=coroutine.resume(c);local x,y=coroutine.resume(c);return tostring(a)..':'..b..':'..tostring(x)..':'..y", "filter.lua").unwrap(), vec![Value::String("true:one:true:two".into())]);
}
#[test]
fn nested_frames_keep_arguments_nil_slots_and_side_effects() {
    assert_eq!(Runtime::new(100_000).run("local n=0; local function nested(x) n=n+1; local a,b=coroutine.yield(x,nil); return a,b,n end; local c=coroutine.create(function(x) return nested(x) end); local a,b,d=coroutine.resume(c,'one'); local x,y,z,n=coroutine.resume(c,'two',nil); return a,b,d,x,y,z,n", "filter.lua").unwrap(), vec![Value::Bool(true),Value::String("one".into()),Value::Nil,Value::Bool(true),Value::String("two".into()),Value::Nil,Value::Integer(1)]);
}
#[test]
fn completion_failure_and_running_coroutines() {
    for (source, expected) in [
        (
            "local c=coroutine.create(function() return 'done' end); coroutine.resume(c); local ok,msg=coroutine.resume(c); return tostring(ok)..':'..msg..':'..type(c)",
            "false:cannot resume dead coroutine:thread",
        ),
        (
            "local c=coroutine.create(function() coroutine.yield(); error('broken',0) end); coroutine.resume(c); local ok,msg=coroutine.resume(c); local again=coroutine.resume(c); return tostring(ok)..':'..msg..':'..tostring(again)",
            "false:broken:false",
        ),
        (
            "local c; c=coroutine.create(function() local ok=coroutine.resume(c); return tostring(ok) end); local ok,v=coroutine.resume(c); return tostring(ok)..':'..v",
            "true:false",
        ),
        (
            "local c=coroutine.create(function() local n=0; for i=1,3 do n=n+1; coroutine.yield(n) end; return n end); local _,a=coroutine.resume(c); local _,b=coroutine.resume(c); local _,d=coroutine.resume(c); local _,e=coroutine.resume(c); return a..':'..b..':'..d..':'..e",
            "1:2:3:3",
        ),
    ] {
        assert_eq!(
            Runtime::new(100_000).run(source, "filter.lua").unwrap(),
            vec![Value::String(expected.into())]
        );
    }
}
#[test]
fn resumptions_share_the_invocation_budget() {
    let error=Runtime::new(1000).run("local c=coroutine.create(function() while true do coroutine.yield() end end); while true do coroutine.resume(c) end", "filter.lua").unwrap_err();
    assert!(error.message.contains("instruction limit"), "{error}");
}

#[test]
fn independent_threads_keep_shared_captures_and_error_values() {
    for (source, expected) in [
        (
            "local n=0; local function f(x) n=n+1; coroutine.yield(x); return n end; local a,b=coroutine.create(f),coroutine.create(f); local _,x=coroutine.resume(a,'a'); local _,y=coroutine.resume(b,'b'); local _,z=coroutine.resume(a); return x..y..z",
            vec![Value::String("ab2".into())],
        ),
        (
            "local c=coroutine.create(function() return coroutine.yield('one',nil) end); local a,b,c1=coroutine.resume(c);local x,y,z=coroutine.resume(c,'two',nil);return a,b,c1,x,y,z",
            vec![
                Value::Bool(true),
                Value::String("one".into()),
                Value::Nil,
                Value::Bool(true),
                Value::String("two".into()),
                Value::Nil,
            ],
        ),
        (
            "local t={};local c=coroutine.create(function() error(t,0) end);local ok,v=coroutine.resume(c);return ok,v==t,coroutine.resume(c)",
            vec![
                Value::Bool(false),
                Value::Bool(true),
                Value::Bool(false),
                Value::String("cannot resume dead coroutine".into()),
            ],
        ),
        (
            "local c=coroutine.create(function() coroutine.yield();error('broken') end);coroutine.resume(c);return coroutine.resume(c)",
            vec![
                Value::Bool(false),
                Value::String("[string \"filter.lua\"]:1: broken".into()),
            ],
        ),
        (
            "local a=coroutine.create(function() local b=coroutine.create(function() coroutine.yield('inner');return 'done' end);local _,v=coroutine.resume(b);coroutine.yield(v);return coroutine.resume(b) end);local x,y=coroutine.resume(a);local z,w,v=coroutine.resume(a);return x,y,z,w,v",
            vec![
                Value::Bool(true),
                Value::String("inner".into()),
                Value::Bool(true),
                Value::Bool(true),
                Value::String("done".into()),
            ],
        ),
    ] {
        assert_eq!(
            Runtime::new(100_000).run(source, "filter.lua").unwrap(),
            expected,
            "{source}"
        );
    }
}
#[test]
fn coroutine_cannot_swallow_host_capability_failure() {
    let error=Runtime::new(100_000).run("local c=coroutine.create(function() __pandoc_unsupported('capability denied') end);return coroutine.resume(c)","filter.lua").unwrap_err();
    assert_eq!(error.message, "capability denied");
}
