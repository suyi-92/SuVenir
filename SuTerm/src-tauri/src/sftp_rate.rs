use std::time::{Duration, Instant};

pub(super) const MAX_MIB_PER_SECOND: usize = 256;

#[derive(Default)]
pub(super) struct DataPacer {
    mib_per_second: usize,
    next_window: Option<Instant>,
}

impl DataPacer {
    pub(super) fn remaining(&mut self, mib_per_second: usize, now: Instant) -> Duration {
        if self.mib_per_second != mib_per_second {
            self.mib_per_second = mib_per_second;
            self.next_window = None;
        }
        self.next_window
            .map_or(Duration::ZERO, |next| next.saturating_duration_since(now))
    }

    pub(super) fn charge(&mut self, bytes: usize, started: Instant) {
        if self.mib_per_second != 0 {
            let bytes_per_second = self.mib_per_second as u64 * 1024 * 1024;
            let spacing =
                Duration::from_nanos((bytes as u64 * 1_000_000_000).div_ceil(bytes_per_second));
            // Network and local IO time count toward spacing. An idle or
            // paused connection does not accumulate a larger burst allowance.
            self.next_window = Some(started + spacing);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sftp_protocol::{CHUNK, PIPELINE_BYTES};

    #[test]
    fn sftp_rate_spaces_window_requests_and_applies_changes_without_stale_waits() {
        let start = Instant::now();
        let mut pacer = DataPacer::default();
        pacer.charge(PIPELINE_BYTES, start);
        assert_eq!(pacer.remaining(0, start), Duration::ZERO);
        assert_eq!(pacer.remaining(1, start), Duration::ZERO);
        pacer.charge(PIPELINE_BYTES, start);
        assert_eq!(
            pacer.remaining(1, start + Duration::from_millis(10)),
            Duration::from_millis(240)
        );
        let next = start + Duration::from_secs(5);
        assert_eq!(pacer.remaining(1, next), Duration::ZERO);
        pacer.charge(CHUNK, next);
        assert_eq!(pacer.remaining(1, next), Duration::from_micros(31_250));
        assert_eq!(pacer.remaining(8, next), Duration::ZERO);
        pacer.charge(PIPELINE_BYTES, next);
        assert_eq!(pacer.remaining(8, next), Duration::from_micros(31_250));
        assert_eq!(pacer.remaining(0, next), Duration::ZERO);
    }
}
