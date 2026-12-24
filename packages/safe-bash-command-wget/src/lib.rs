//! Argument parsing for the native single-GET/stdout profile.

pub struct WgetArguments<'a> {
    pub url: &'a str,
    pub quiet: bool,
}

impl<'a> WgetArguments<'a> {
    pub fn parse(args: &'a [String]) -> Result<Self, &'static str> {
        let mut quiet = false;
        let mut output = None;
        let mut url = None;
        let mut positional = false;
        let mut args = args.iter();
        while let Some(arg) = args.next() {
            if !positional {
                match arg.as_str() {
                    "--" => {
                        positional = true;
                        continue;
                    }
                    "-q" | "--quiet" => {
                        quiet = true;
                        continue;
                    }
                    "-O" | "--output-document" => {
                        output = args.next().map(String::as_str);
                        if output.is_none() {
                            return Err("output document requires an argument");
                        }
                        continue;
                    }
                    _ => {}
                }
                if let Some(value) = arg
                    .strip_prefix("--output-document=")
                    .or_else(|| arg.strip_prefix("-O"))
                {
                    output = Some(value);
                    continue;
                }
                if arg.starts_with('-') {
                    return Err("supported profile: wget [-q] -O - URL");
                }
            }
            if url.replace(arg).is_some() {
                return Err("exactly one URL is supported");
            }
        }
        if output != Some("-") {
            return Err("this profile requires -O - (stdout)");
        }
        let url = url.ok_or("missing URL")?.as_str();
        Ok(Self { url, quiet })
    }
}
