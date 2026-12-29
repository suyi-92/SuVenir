pub mod addresses;
mod bound_socket;
pub mod dns;
pub mod gateway;
mod schannel;

#[cfg(test)]
#[path = "../../../../tests/native/network.rs"]
mod tests;
