use crate::{cli::Action, diagnostics};
use suwifi_core::{
    clock::CancelToken,
    identity::Profile,
    settings::Settings,
    setup::{execute, Operation, ProfileAuthority, Result, SetupFs},
};
use suwifi_win32::{
    error::native_error,
    scm::{account, Manager},
    storage::Files,
    wlan::WlanClient,
};
use uuid::Uuid;

struct Authority;
impl ProfileAuthority for Authority {
    fn profiles(&mut self, settings: &Settings) -> Result<Vec<Profile>> {
        let adapter = Uuid::parse_str(&settings.adapter).map_err(|_| native_error(87))?;
        WlanClient::default()
            .profiles(adapter, &CancelToken::new())
            .map_err(native_error)
    }
}
pub fn run(id: Uuid, action: Action) -> Result<()> {
    let mut files = Files::machine()?;
    let result = (|| {
        if !account::is_admin()? {
            return Err(native_error(5));
        }
        let exe = std::env::current_exe().map_err(diagnostics::io)?;
        let binary;
        let operation = match &action {
            Action::Apply { xml, verify } => {
                binary = std::fs::read(&exe).map_err(diagnostics::io)?;
                Operation::Apply {
                    submission: xml,
                    binary: &binary,
                    verify: *verify,
                }
            }
            Action::Remove(expected) => Operation::Remove {
                expected: expected.as_ref(),
                keep_binary: files.is_installed_image(&exe),
            },
        };
        execute(&mut files, &mut Manager, &mut Authority, id, operation).map(|_| ())
    })();
    if let Err(e) = &result {
        if e.transaction_id.is_none() {
            let _ = files.diagnostic(id, &e.message);
        }
    }
    result
}
