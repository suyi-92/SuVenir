use crate::settings::{domain_name, ProbeTarget};

impl ProbeTarget {
    pub fn tls_name(&self) -> Option<String> {
        domain_name(
            self.sni_host
                .as_deref()
                .filter(|s| !s.is_empty())
                .unwrap_or(&self.host),
        )
    }
}
