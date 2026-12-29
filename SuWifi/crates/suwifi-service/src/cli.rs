use base64::{engine::general_purpose::STANDARD, Engine};
use suwifi_core::storage::baseline::ConfigBaseline;
use uuid::Uuid;

#[derive(Debug, PartialEq)]
pub enum Command {
    Service,
    Setup { id: Uuid, action: Action },
}
#[derive(Debug, PartialEq)]
pub enum Action {
    Apply { xml: String, verify: bool },
    Remove(Option<ConfigBaseline>),
}

fn decode(s: &str) -> Option<String> {
    String::from_utf8(STANDARD.decode(s).ok()?).ok()
}
fn id(text: &str) -> Option<Uuid> {
    if text.len() != 32 || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Uuid::parse_str(text).ok().filter(|id| !id.is_nil())
}
pub fn parse(args: &[String]) -> Option<Command> {
    let (cmd, tail) = args.split_first()?;
    let (action, rest) = match cmd.as_str() {
        "--service" if tail.is_empty() => return Some(Command::Service),
        "--apply" => {
            let (encoded, rest) = tail.split_first()?;
            if encoded.is_empty() {
                return None;
            }
            let (verify, rest) = match rest.split_last() {
                Some((flag, rest)) if flag == "--verify" => (true, rest),
                _ => (false, rest),
            };
            (
                Action::Apply {
                    xml: decode(encoded)?,
                    verify,
                },
                rest,
            )
        }
        "--remove" => {
            let (baseline, rest) = match tail.split_first() {
                Some((flag, rest)) if flag.starts_with("--") => {
                    let baseline = match flag.as_str() {
                        "--missing" => ConfigBaseline::Missing,
                        "--damaged" => ConfigBaseline::Corrupt,
                        _ => ConfigBaseline::Valid {
                            generation: decode(flag.strip_prefix("--generation=")?)?,
                        },
                    };
                    (Some(baseline), rest)
                }
                _ => (None, tail),
            };
            (Action::Remove(baseline), rest)
        }
        _ => return None,
    };
    let id = match rest {
        [] => Uuid::new_v4(),
        [s] => id(s)?,
        _ => return None,
    };
    Some(Command::Setup { id, action })
}

#[derive(Default, Debug, PartialEq)]
pub struct Startup {
    pub generation: Option<String>,
    pub verify: bool,
}
impl Startup {
    pub fn parse(args: &[String]) -> Option<Self> {
        let mut startup = Self::default();
        for arg in args {
            if arg == "verify-online" && !startup.verify {
                startup.verify = true;
            } else {
                let g = arg.strip_prefix("generation=")?;
                if startup.generation.is_some() {
                    return None;
                }
                id(g)?;
                startup.generation = Some(g.into());
            }
        }
        Some(startup)
    }
}
