//! The three recovery browsers share an explicit, read-only error contract.
//! Writers keep their existing string errors and reliability decisions.
use serde::Serialize;

pub const READ_STORE_BUSY: &str = "SFTP_RECOVERY_READ_STORE_BUSY";
pub const READ_SNAPSHOT_UPDATING: &str = "SFTP_RECOVERY_READ_SNAPSHOT_UPDATING";
pub const READ_RECORD_CHANGED: &str = "SFTP_RECOVERY_READ_RECORD_CHANGED";

#[derive(Debug, Serialize)]
pub struct RecoveryReadError {
    pub code: String,
    pub message: String,
}

pub fn read_message(message: String) -> String {
    // This prefix describes a writer's fail-stop behavior. A browser has not
    // stopped any task; retain the actual fault without that writer assertion.
    message.replace(
        "SFTP 目录恢复资料不可用，已停止新的文件修改：",
        "SFTP 目录恢复资料不可用：",
    )
}

pub fn read_error(error: String) -> RecoveryReadError {
    let (code, message) = match error.as_str() {
        READ_STORE_BUSY => ("storeBusy", "恢复资料正在更新或被占用，请稍后刷新".into()),
        READ_SNAPSHOT_UPDATING => (
            "snapshotUpdating",
            "恢复资料的读取快照正在更新，请稍后刷新".into(),
        ),
        READ_RECORD_CHANGED => (
            "recordChanged",
            "恢复记录或分页已变化，请刷新后重新选择".into(),
        ),
        _ => ("unavailable", read_message(error)),
    };
    RecoveryReadError {
        code: code.into(),
        message,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_exact_read_sentinels_are_transient() {
        assert_eq!(read_error(READ_STORE_BUSY.into()).code, "storeBusy");
        assert_eq!(
            read_error(READ_SNAPSHOT_UPDATING.into()).code,
            "snapshotUpdating"
        );
        assert_eq!(read_error(READ_RECORD_CHANGED.into()).code, "recordChanged");
        for error in [
            "另一窗口正在使用锁，请稍后重试",
            "SFTP_TREE_WRITER_BUSY",
            "SFTP_TREE_WRITER_WAIT_CANCELLED",
            "SFTP_RECOVERY_READ_STORE_BUSY: permission denied",
        ] {
            let result = read_error(error.into());
            assert_eq!(result.code, "unavailable");
            assert_eq!(result.message, error);
        }
        assert_eq!(
            read_error("SFTP 目录恢复资料不可用，已停止新的文件修改：资料摘要不匹配".into())
                .message,
            "SFTP 目录恢复资料不可用：资料摘要不匹配"
        );
        assert!(!read_message("SFTP 目录恢复资料不可用，已停止新的文件修改：a；SFTP 目录恢复资料不可用，已停止新的文件修改：b".into()).contains("停止新的文件修改"));
    }
}
