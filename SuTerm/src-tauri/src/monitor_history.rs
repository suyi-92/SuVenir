//! Bounded monitor history. Only the main-window command gate can reach this store.
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::State;

const DAY: i64 = 86_400_000;
const BUDGET: u64 = 512 * 1024 * 1024;
// Leave room for the WAL, its shared-memory file, and a bounded transaction.
const DATABASE_BUDGET: u64 = 480 * 1024 * 1024;
const MAX_ROWS: i64 = 1_500_000;

#[derive(Default, Clone)]
pub struct MonitorHistory(Arc<Mutex<HistoryState>>);
#[derive(Default)]
struct HistoryState {
    path: Option<PathBuf>,
    store: Option<Store>,
    error: String,
}
struct Store {
    connection: Connection,
    path: PathBuf,
    writes: u32,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Record {
    identity: String,
    host_id: String,
    name: String,
    endpoint: String,
    time: i64,
    attempt: String,
    boot: String,
    cpu: Option<f64>,
    memory: Option<f64>,
    network_rx: Option<f64>,
    network_tx: Option<f64>,
    disk_used: Option<f64>,
    disk_total: Option<f64>,
    gap: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Query {
    identity: Option<String>,
    target_key: Option<String>,
    from: i64,
    to: i64,
    step_ms: i64,
    max_points: usize,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Point {
    time: i64,
    cpu: Option<f64>,
    memory: Option<f64>,
    network_rx: Option<f64>,
    network_tx: Option<f64>,
    disk_used: Option<f64>,
    disk_total: Option<f64>,
    gap: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultPage {
    points: Vec<Point>,
    first_time: Option<i64>,
    last_time: Option<i64>,
    step_ms: i64,
    database_bytes: u64,
    budget_bytes: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    key: String,
    host_id: String,
    name: String,
    endpoint: String,
    first_time: i64,
    last_time: i64,
}

fn key(identity: &str) -> Result<String, String> {
    if identity.is_empty() || identity.len() > 16_384 {
        return Err("监控目标身份无效。".into());
    }
    Ok(format!("{:x}", Sha256::digest(identity.as_bytes())))
}
fn failure(error: impl std::fmt::Display) -> String {
    format!("监控历史存储失败，请保留原库并重试。{error}")
}
fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(i64::MAX as u128) as i64
}
impl MonitorHistory {
    pub fn configure(&self, path: Result<PathBuf, String>) {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        match path {
            Ok(path) => {
                state.path = Some(path.clone());
                match Store::open(path) {
                    Ok(store) => {
                        state.store = Some(store);
                        state.error.clear();
                    }
                    Err(error) => {
                        state.store = None;
                        state.error = error;
                    }
                }
            }
            Err(error) => {
                state.store = None;
                state.error = error;
            }
        }
    }
    fn access<T>(&self, action: impl FnOnce(&mut Store) -> Result<T, String>) -> Result<T, String> {
        let mut state = self.0.lock().map_err(failure)?;
        if state.store.is_none() {
            return Err(if state.error.is_empty() {
                "监控历史尚未初始化。".into()
            } else {
                state.error.clone()
            });
        }
        let result = action(state.store.as_mut().unwrap());
        if let Err(error) = &result {
            state.error = error.clone();
        }
        result
    }
    fn retry(&self) -> Result<(), String> {
        let path = self
            .0
            .lock()
            .map_err(failure)?
            .path
            .clone()
            .ok_or("监控历史目录不可用。")?;
        let store = Store::open(path)?;
        let mut state = self.0.lock().map_err(failure)?;
        state.store = Some(store);
        state.error.clear();
        Ok(())
    }
}
impl Store {
    fn open(path: PathBuf) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(failure)?;
        }
        let connection = Connection::open(&path).map_err(failure)?;
        connection
            .busy_timeout(Duration::from_secs(2))
            .map_err(failure)?;
        let version: i64 = connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .map_err(failure)?;
        if version != 0 && version != 1 {
            return Err("监控历史版本较新，已保留原库并停止写入。".into());
        }
        let existing_tables: i64 = connection.query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'", [], |row| row.get(0)).map_err(failure)?;
        if version == 0 && existing_tables > 0 {
            return Err("监控历史库格式无法识别，已保留原库。".into());
        }
        if version == 0 {
            connection
                .execute_batch("PRAGMA auto_vacuum=INCREMENTAL;")
                .map_err(failure)?;
        }
        connection.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA journal_size_limit=16777216; PRAGMA wal_autocheckpoint=1000; PRAGMA foreign_keys=ON;").map_err(failure)?;
        let page_size: u64 = connection
            .pragma_query_value(None, "page_size", |row| row.get(0))
            .map_err(failure)?;
        connection
            .pragma_update(None, "max_page_count", DATABASE_BUDGET / page_size)
            .map_err(failure)?;
        connection.execute_batch("BEGIN IMMEDIATE;
            CREATE TABLE IF NOT EXISTS targets (key TEXT PRIMARY KEY, host_id TEXT NOT NULL, name TEXT NOT NULL, endpoint TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS detail (
                target TEXT NOT NULL REFERENCES targets(key), time INTEGER NOT NULL, attempt TEXT NOT NULL, boot TEXT NOT NULL,
                cpu REAL, memory REAL, rx REAL, tx REAL, used REAL, total REAL, gap INTEGER NOT NULL,
                PRIMARY KEY(target,time,attempt));
            CREATE INDEX IF NOT EXISTS detail_time ON detail(time);
            CREATE TABLE IF NOT EXISTS minutes (
                target TEXT NOT NULL REFERENCES targets(key), time INTEGER NOT NULL, attempt TEXT NOT NULL, boot TEXT NOT NULL,
                cpu REAL NOT NULL, nc INTEGER NOT NULL, memory REAL NOT NULL, nm INTEGER NOT NULL,
                rx REAL NOT NULL, nr INTEGER NOT NULL, tx REAL NOT NULL, nt INTEGER NOT NULL,
                used REAL NOT NULL, nu INTEGER NOT NULL, total REAL NOT NULL, nd INTEGER NOT NULL, gap INTEGER NOT NULL,
                first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
                PRIMARY KEY(target,time));
            CREATE INDEX IF NOT EXISTS minutes_time ON minutes(time);
            PRAGMA user_version=1; COMMIT;").map_err(failure)?;
        Ok(Self {
            connection,
            path,
            writes: 0,
        })
    }
    fn write(&mut self, records: Vec<Record>, clock: i64) -> Result<(), String> {
        if records.is_empty() || records.len() > 32 {
            return Err("监控历史批次须为 1–32 项。".into());
        }
        for record in &records {
            validate_record(record, clock)?;
        }
        self.reserve_capacity()?;
        self.writes = self.writes.wrapping_add(1);
        let transaction = self.connection.transaction().map_err(failure)?;
        for record in records {
            let target = key(&record.identity)?;
            transaction.execute("INSERT INTO targets VALUES (?1,?2,?3,?4) ON CONFLICT(key) DO UPDATE SET name=excluded.name,endpoint=excluded.endpoint",
                params![target, record.host_id, record.name, record.endpoint]).map_err(failure)?;
            let previous: Option<(i64, String, String)> = transaction.query_row("SELECT time,attempt,boot FROM detail WHERE target=?1 ORDER BY time DESC LIMIT 1", [&target],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).optional().map_err(failure)?;
            let gap = record.gap
                || previous.as_ref().is_none_or(|previous| {
                    previous.1 != record.attempt
                        || previous.2 != record.boot
                        || record.time - previous.0 > 15_000
                        || record.time < previous.0
                });
            let inserted = transaction
                .execute(
                    "INSERT OR IGNORE INTO detail VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
                    params![
                        target,
                        record.time,
                        record.attempt,
                        record.boot,
                        record.cpu,
                        record.memory,
                        record.network_rx,
                        record.network_tx,
                        record.disk_used,
                        record.disk_total,
                        gap
                    ],
                )
                .map_err(failure)?;
            if inserted == 0 {
                continue;
            }
            transaction.execute("INSERT INTO minutes VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19)
                ON CONFLICT(target,time) DO UPDATE SET
                gap=MAX(minutes.gap,excluded.gap,minutes.attempt!=excluded.attempt,minutes.boot!=excluded.boot), attempt=excluded.attempt,boot=excluded.boot,
                cpu=minutes.cpu+excluded.cpu,nc=minutes.nc+excluded.nc,memory=minutes.memory+excluded.memory,nm=minutes.nm+excluded.nm,
                rx=minutes.rx+excluded.rx,nr=minutes.nr+excluded.nr,tx=minutes.tx+excluded.tx,nt=minutes.nt+excluded.nt,
                used=minutes.used+excluded.used,nu=minutes.nu+excluded.nu,total=minutes.total+excluded.total,nd=minutes.nd+excluded.nd,
                first_seen=MIN(minutes.first_seen,excluded.first_seen),last_seen=MAX(minutes.last_seen,excluded.last_seen)",
                params![target, record.time / 60_000 * 60_000, record.attempt, record.boot,
                    record.cpu.unwrap_or(0.), i64::from(record.cpu.is_some()), record.memory.unwrap_or(0.), i64::from(record.memory.is_some()),
                    record.network_rx.unwrap_or(0.), i64::from(record.network_rx.is_some()), record.network_tx.unwrap_or(0.), i64::from(record.network_tx.is_some()),
                    record.disk_used.unwrap_or(0.), i64::from(record.disk_used.is_some()), record.disk_total.unwrap_or(0.), i64::from(record.disk_total.is_some()), gap, record.time, record.time]).map_err(failure)?;
        }
        transaction
            .execute("DELETE FROM detail WHERE time<?1", [clock - DAY])
            .map_err(failure)?;
        transaction
            .execute("DELETE FROM minutes WHERE time<?1", [clock - 30 * DAY])
            .map_err(failure)?;
        if self.writes % 60 == 0 {
            // These bounded indexed maintenance passes run at most once per 60 batches.
            for table in ["detail", "minutes"] {
                transaction.execute(&format!("DELETE FROM {table} WHERE time < (SELECT time FROM {table} ORDER BY time DESC LIMIT 1 OFFSET ?1)"), [MAX_ROWS]).map_err(failure)?;
            }
            transaction.execute("DELETE FROM targets WHERE key NOT IN (SELECT target FROM minutes UNION SELECT target FROM detail)", []).map_err(failure)?;
        }
        transaction.commit().map_err(failure)?;
        // Reclaim a bounded number of free pages and keep the WAL below its budget.
        self.connection
            .execute_batch("PRAGMA incremental_vacuum(256); PRAGMA wal_checkpoint(TRUNCATE);")
            .map_err(failure)?;
        Ok(())
    }
    fn reserve_capacity(&mut self) -> Result<(), String> {
        let page_size: u64 = self
            .connection
            .pragma_query_value(None, "page_size", |row| row.get(0))
            .map_err(failure)?;
        let pages: u64 = self
            .connection
            .pragma_query_value(None, "page_count", |row| row.get(0))
            .map_err(failure)?;
        let free: u64 = self
            .connection
            .pragma_query_value(None, "freelist_count", |row| row.get(0))
            .map_err(failure)?;
        if (pages - free) * page_size < DATABASE_BUDGET - 16 * 1024 * 1024 {
            return Ok(());
        }
        let transaction = self.connection.transaction().map_err(failure)?;
        // Leave a transaction reserve and delete oldest time slices across both tiers.
        for _ in 0..8 {
            let detail: Option<i64> = transaction
                .query_row("SELECT MIN(time) FROM detail", [], |row| row.get(0))
                .map_err(failure)?;
            let minutes: Option<i64> = transaction
                .query_row("SELECT MIN(time) FROM minutes", [], |row| row.get(0))
                .map_err(failure)?;
            let table = match (detail, minutes) {
                (None, None) => break,
                (Some(_), None) => "detail",
                (None, Some(_)) => "minutes",
                (Some(detail), Some(minutes)) => {
                    if detail < minutes {
                        "detail"
                    } else {
                        "minutes"
                    }
                }
            };
            transaction.execute(&format!("DELETE FROM {table} WHERE rowid IN (SELECT rowid FROM {table} ORDER BY time LIMIT 10000)"), []).map_err(failure)?;
        }
        transaction.commit().map_err(failure)?;
        self.connection
            .execute_batch("PRAGMA incremental_vacuum(256); PRAGMA wal_checkpoint(TRUNCATE);")
            .map_err(failure)?;
        Ok(())
    }
    fn query(&self, query: Query, clock: i64) -> Result<ResultPage, String> {
        if query.from < 0
            || query.to <= query.from
            || query.to - query.from > 31 * DAY
            || query.step_ms < 1_000
            || !(1..=1_000).contains(&query.max_points)
        {
            return Err("监控历史查询范围或粒度无效，单次最多 31 天、1000 点。".into());
        }
        let target = match (query.identity, query.target_key) {
            (Some(identity), None) => key(&identity)?,
            (None, Some(target))
                if target.len() == 64 && target.bytes().all(|byte| byte.is_ascii_hexdigit()) =>
            {
                target
            }
            _ => return Err("监控历史查询必须绑定一个目标代际。".into()),
        };
        let minimum_step =
            (query.to - query.from + query.max_points as i64 - 1) / query.max_points as i64;
        let step = query.step_ms.max(minimum_step);
        let step = if step >= 60_000 || query.from < clock - DAY {
            ((step + 59_999) / 60_000) * 60_000
        } else {
            step
        };
        let table = if step >= 60_000 { "minutes" } else { "detail" };
        let columns = if table == "minutes" {
            "SUM(cpu)/NULLIF(SUM(nc),0),SUM(memory)/NULLIF(SUM(nm),0),SUM(rx)/NULLIF(SUM(nr),0),SUM(tx)/NULLIF(SUM(nt),0),SUM(used)/NULLIF(SUM(nu),0),SUM(total)/NULLIF(SUM(nd),0)"
        } else {
            "AVG(cpu),AVG(memory),AVG(rx),AVG(tx),AVG(used),AVG(total)"
        };
        let sql = format!("SELECT (time/?4)*?4,{columns},MAX(gap),MIN(attempt),MAX(attempt),MIN(boot),MAX(boot) FROM {table} WHERE target=?1 AND time>=?2 AND time<?3 GROUP BY time/?4 ORDER BY time/?4 LIMIT ?5");
        let mut statement = self.connection.prepare(&sql).map_err(failure)?;
        let mut rows = statement
            .query(params![
                target,
                query.from,
                query.to,
                step,
                query.max_points as i64
            ])
            .map_err(failure)?;
        let mut points = Vec::new();
        let mut previous: Option<(i64, String, String)> = None;
        while let Some(row) = rows.next().map_err(failure)? {
            let time: i64 = row.get(0).map_err(failure)?;
            let attempt: String = row.get(8).map_err(failure)?;
            let last_attempt: String = row.get(9).map_err(failure)?;
            let boot: String = row.get(10).map_err(failure)?;
            let last_boot: String = row.get(11).map_err(failure)?;
            let gap: bool = row.get(7).map_err(failure)?;
            let gap = gap
                || attempt != last_attempt
                || boot != last_boot
                || previous.as_ref().is_some_and(|previous| {
                    time - previous.0 > step * 2 || previous.1 != attempt || previous.2 != boot
                });
            points.push(Point {
                time,
                cpu: row.get(1).map_err(failure)?,
                memory: row.get(2).map_err(failure)?,
                network_rx: row.get(3).map_err(failure)?,
                network_tx: row.get(4).map_err(failure)?,
                disk_used: row.get(5).map_err(failure)?,
                disk_total: row.get(6).map_err(failure)?,
                gap,
            });
            previous = Some((time, last_attempt, last_boot));
        }
        let (first_time, last_time) = self
            .connection
            .query_row(
                "SELECT MIN(first_seen),MAX(last_seen) FROM minutes WHERE target=?1",
                [&target],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(failure)?;
        Ok(ResultPage {
            points,
            first_time,
            last_time,
            step_ms: step,
            database_bytes: self.bytes(),
            budget_bytes: BUDGET,
        })
    }
    fn bytes(&self) -> u64 {
        [
            self.path.clone(),
            PathBuf::from(format!("{}-wal", self.path.display())),
            PathBuf::from(format!("{}-shm", self.path.display())),
        ]
        .iter()
        .filter_map(|path| std::fs::metadata(path).ok())
        .map(|metadata| metadata.len())
        .sum()
    }
    fn targets(&self) -> Result<Vec<Target>, String> {
        let mut statement = self.connection.prepare("SELECT t.key,t.host_id,t.name,t.endpoint,MIN(m.first_seen),MAX(m.last_seen) FROM targets t JOIN minutes m ON m.target=t.key GROUP BY t.key ORDER BY MAX(m.last_seen) DESC LIMIT 256").map_err(failure)?;
        let rows = statement
            .query_map([], |row| {
                Ok(Target {
                    key: row.get(0)?,
                    host_id: row.get(1)?,
                    name: row.get(2)?,
                    endpoint: row.get(3)?,
                    first_time: row.get(4)?,
                    last_time: row.get(5)?,
                })
            })
            .map_err(failure)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(failure)
    }
}
fn validate_record(record: &Record, clock: i64) -> Result<(), String> {
    key(&record.identity)?;
    if record.host_id.is_empty()
        || record.host_id.len() > 1024
        || record.name.len() > 1024
        || record.endpoint.len() > 2048
        || record.attempt.is_empty()
        || record.attempt.len() > 128
        || record.boot.is_empty()
        || record.boot.len() > 128
        || record.time < clock - DAY
        || record.time > clock + 60_000
    {
        return Err("监控历史样本身份、时间或大小无效。".into());
    }
    for number in [
        record.cpu,
        record.memory,
        record.network_rx,
        record.network_tx,
        record.disk_used,
        record.disk_total,
    ]
    .into_iter()
    .flatten()
    {
        if !number.is_finite() || number < 0. || number > 1e20 {
            return Err("监控历史指标超出范围。".into());
        }
    }
    if record.cpu.is_some_and(|value| value > 100.)
        || record.memory.is_some_and(|value| value > 100.)
    {
        return Err("监控历史使用率超出范围。".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn monitor_history_write(
    state: State<'_, MonitorHistory>,
    records: Vec<Record>,
) -> Result<(), String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.access(|store| store.write(records, now())))
        .await
        .map_err(failure)?
}
#[tauri::command]
pub async fn monitor_history_query(
    state: State<'_, MonitorHistory>,
    query: Query,
) -> Result<ResultPage, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.access(|store| store.query(query, now())))
        .await
        .map_err(failure)?
}
#[tauri::command]
pub async fn monitor_history_targets(
    state: State<'_, MonitorHistory>,
) -> Result<Vec<Target>, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.access(|store| store.targets()))
        .await
        .map_err(failure)?
}
#[tauri::command]
pub async fn monitor_history_retry(state: State<'_, MonitorHistory>) -> Result<(), String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.retry())
        .await
        .map_err(failure)?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn record(time: i64) -> Record {
        Record {
            identity: "target-generation".into(),
            host_id: "host".into(),
            name: "监控测试".into(),
            endpoint: "u@127.0.0.1:22".into(),
            time,
            attempt: "attempt".into(),
            boot: "boot".into(),
            cpu: Some(50.),
            memory: Some(25.),
            network_rx: Some(1024.),
            network_tx: Some(2048.),
            disk_used: Some(50.),
            disk_total: Some(100.),
            gap: false,
        }
    }
    fn query(clock: i64) -> Query {
        Query {
            identity: Some("target-generation".into()),
            target_key: None,
            from: clock - DAY,
            to: clock + 60_000,
            step_ms: 5_000,
            max_points: 600,
        }
    }
    #[test]
    fn persists_reopens_queries_and_deduplicates_retries() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("history.sqlite3");
        let clock = now();
        let mut store = Store::open(path.clone()).unwrap();
        store
            .write(vec![record(clock), record(clock)], clock)
            .unwrap();
        assert_eq!(
            store
                .connection
                .query_row("SELECT count(*) FROM detail", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            1
        );
        drop(store);
        let store = Store::open(path).unwrap();
        let result = store.query(query(clock), clock).unwrap();
        assert_eq!(result.points.len(), 1);
        assert_eq!(result.points[0].network_rx, Some(1024.));
        assert!(result.points[0].gap);
        assert_eq!(store.targets().unwrap().len(), 1);
    }
    #[test]
    fn target_attempt_boot_and_time_gaps_are_isolated() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = Store::open(directory.path().join("history.sqlite3")).unwrap();
        let clock = now();
        let mut reboot = record(clock + 5_000);
        reboot.boot = "boot-2".into();
        let mut other = record(clock + 10_000);
        other.identity = "another-generation".into();
        other.cpu = Some(99.);
        store
            .write(vec![record(clock), reboot, other], clock + 10_000)
            .unwrap();
        let result = store
            .query(
                Query {
                    from: clock - 1,
                    to: clock + 20_000,
                    step_ms: 1_000,
                    max_points: 600,
                    ..query(clock)
                },
                clock,
            )
            .unwrap();
        assert_eq!(result.points.len(), 2);
        assert!(result.points.iter().all(|point| point.gap));
        assert!(result.points.iter().all(|point| point.cpu == Some(50.)));
    }
    #[test]
    fn retention_preserves_minute_history_and_bounds_queries() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = Store::open(directory.path().join("history.sqlite3")).unwrap();
        let clock = now();
        store
            .write(vec![record(clock - DAY + 1_000)], clock)
            .unwrap();
        store
            .write(vec![record(clock + 5_000)], clock + 10_000)
            .unwrap();
        assert_eq!(
            store
                .connection
                .query_row("SELECT count(*) FROM detail", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            store
                .connection
                .query_row("SELECT count(*) FROM minutes", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            2
        );
        assert!(store
            .query(
                Query {
                    max_points: 1001,
                    ..query(clock)
                },
                clock
            )
            .is_err());
        assert!(store.bytes() < BUDGET);
    }
    #[test]
    fn corrupt_or_future_version_is_preserved() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("history.sqlite3");
        std::fs::write(&path, b"original invalid database").unwrap();
        assert!(Store::open(path.clone()).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"original invalid database");
        let path = directory.path().join("future.sqlite3");
        let connection = Connection::open(&path).unwrap();
        connection.pragma_update(None, "user_version", 99).unwrap();
        drop(connection);
        assert!(Store::open(path.clone()).is_err());
        let connection = Connection::open(path).unwrap();
        assert_eq!(
            connection
                .pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))
                .unwrap(),
            99
        );
    }
    #[test]
    fn full_database_rolls_back_the_batch_and_allows_explicit_retry() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = Store::open(directory.path().join("history.sqlite3")).unwrap();
        let clock = now();
        store.write(vec![record(clock)], clock).unwrap();
        let pages: u64 = store
            .connection
            .pragma_query_value(None, "page_count", |row| row.get(0))
            .unwrap();
        store
            .connection
            .pragma_update(None, "max_page_count", pages + 2)
            .unwrap();
        let records: Vec<Record> = (1..=32)
            .map(|index| {
                let mut record = record(clock + index);
                record.identity = format!("other-target-{index}");
                record.name = "n".repeat(1024);
                record.endpoint = "e".repeat(2048);
                record
            })
            .collect();
        assert!(store.write(records.clone(), clock).is_err());
        assert_eq!(
            store
                .connection
                .query_row("SELECT count(*) FROM detail", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            1
        );
        store
            .connection
            .pragma_update(None, "max_page_count", 100_000)
            .unwrap();
        store.write(records, clock).unwrap();
        assert_eq!(
            store
                .connection
                .query_row("SELECT count(*) FROM detail", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            33
        );
    }
}
