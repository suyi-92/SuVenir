pub mod address;
pub mod dns_wire;
pub mod http;
pub mod presets;
pub mod schedule;
pub mod target;
pub mod transport;

pub use schedule::Probe;
pub use transport::ProbeTransport;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProbeMode {
    Normal,
    LanOnly,
}

#[derive(Debug, Default, Clone)]
pub struct Health {
    pub online: bool,
    pub detail: String,
}
