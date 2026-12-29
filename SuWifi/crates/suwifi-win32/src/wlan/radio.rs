use crate::{error::NativeResult, handles::WlanHandle};
use uuid::Uuid;

pub(crate) fn state(words: &[u32]) -> Option<bool> {
    if radio_off(words) {
        return Some(false);
    }
    let (&count, phys) = words.split_first()?;
    if !(1..=64).contains(&count) {
        return None;
    }
    phys.get(..count as usize * 3)?
        .as_chunks::<3>()
        .0
        .iter()
        .any(|p| p[1] == 1 && p[2] == 1)
        .then_some(true)
}

pub(crate) fn radio_off(words: &[u32]) -> bool {
    let Some((&count, phys)) = words.split_first() else {
        return false;
    };
    (1..=64).contains(&count)
        && phys.get(..count as usize * 3).is_some_and(|rows| {
            rows.as_chunks::<3>()
                .0
                .iter()
                .all(|phy| phy[1] == 2 || phy[2] == 2)
        })
}

impl WlanHandle {
    pub(super) fn radio_off(&self, id: Uuid) -> NativeResult<bool> {
        Ok(radio_off(&self.query(id, 4)?))
    }
}
