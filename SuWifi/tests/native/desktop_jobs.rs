use super::*;
use serde_json::json;

fn ticket(job: Job, generation: u64, seq: u64) -> Ticket {
    Ticket {
        job,
        generation,
        seq,
        adapter_guid: Some(Uuid::from_u128(generation.into()).to_string()),
    }
}
#[test]
fn replacements_cancel_only_the_old_job_and_late_cancel_is_ignored() {
    let mut jobs = Jobs::default();
    let a = ticket(Job::Scan, 1, 1);
    let first = jobs.begin(Job::Scan, a.clone()).unwrap();
    let link = jobs.begin(Job::Link, ticket(Job::Link, 1, 1)).unwrap();
    let b = ticket(Job::Scan, 2, 2);
    let second = jobs.begin(Job::Scan, b.clone()).unwrap();
    assert!(first.is_cancelled());
    jobs.cancel(a.clone());
    jobs.cancel(Ticket {
        adapter_guid: a.adapter_guid.clone(),
        ..b.clone()
    });
    assert!(jobs.begin(Job::Scan, a).is_err());
    assert!(!second.is_cancelled());
    jobs.cancel(b);
    assert!(second.is_cancelled());
    assert!(!link.is_cancelled());
    jobs.lifetime.cancel();
    assert!(link.is_cancelled());
    assert!(jobs.begin(Job::Link, ticket(Job::Link, 2, 2)).is_err());
}
#[test]
fn cancelled_before_dispatch_and_invalid_job_are_rejected() {
    let mut jobs = Jobs::default();
    let t = ticket(Job::Probe, 1, 1);
    jobs.cancel(t.clone());
    assert!(jobs.begin(Job::Probe, t.clone()).is_err());
    assert!(jobs.begin(Job::Link, t).is_err());
    let mut t = ticket(Job::Profiles, 1, 1);
    t.adapter_guid = None;
    assert!(jobs.begin(Job::Profiles, t.clone()).is_err());
    for job in [Job::Config, Job::Adapters, Job::Status] {
        jobs.begin(job, Ticket { job, ..t.clone() }).unwrap();
    }
}

#[tokio::test]
async fn close_discards_pending_reads_but_does_not_kill_authorized_deployment() {
    use crate::state::AppState;
    use std::sync::Arc;
    let state = Arc::new(AppState::default());
    let window = state.clone();
    let result = state
        .background(move |_| {
            window.close();
            Ok(1)
        })
        .await
        .unwrap_err();
    assert_eq!(result.kind, "cancelled");
    state.reload();
    let window = state.clone();
    let result = state
        .deploy(move |token| {
            assert!(!token.is_cancelled());
            window.reload();
            assert!(!token.is_cancelled());
            window.close();
            Ok("committed")
        })
        .await;
    assert_eq!(result.unwrap(), "committed");
    assert!(state.deploy(|_| Ok(())).await.is_err());
}

#[tokio::test]
async fn close_gate_and_deployment_admission_are_mutually_exclusive_with_rollback() {
    use crate::state::AppState;
    let state = AppState::default();

    let deploy_guard = state.try_track_deploy(|| {}).unwrap();
    let busy_err = state.try_begin_close().err().unwrap();
    assert_eq!(busy_err.kind, "busy");
    drop(deploy_guard);

    let failed_close = state.try_begin_close().unwrap();
    // F-03: duplicate try_begin_close while closing is already active must be rejected immediately.
    assert_eq!(state.try_begin_close().err().unwrap().kind, "closing");
    let rejected_validate = state
        .validate_tracked(|| {}, |_| Ok(()))
        .await
        .err()
        .unwrap();
    assert_eq!(rejected_validate.kind, "closing");
    let rejected_deploy = state.deploy_tracked(|| {}, |_| Ok(())).await.err().unwrap();
    assert_eq!(rejected_deploy.kind, "closing");

    // Simulated window.destroy() failure drops CloseGate without commit -> deployment admission recovers.
    drop(failed_close);
    assert_eq!(
        state
            .validate_tracked(|| {}, |_| Ok("recovered"))
            .await
            .unwrap(),
        "recovered"
    );

    // Committed CloseGate permanently blocks both duplicate CloseGate acquisition and new deployment admission.
    state.try_begin_close().unwrap().commit();
    assert_eq!(state.try_begin_close().err().unwrap().kind, "closing");
    assert_eq!(
        state
            .deploy_tracked(|| {}, |_| Ok(()))
            .await
            .err()
            .unwrap()
            .kind,
        "closing"
    );
}
#[test]
fn tickets_accept_only_the_frontend_job_and_guid_shape() {
    let base =
        json!({"job":"link","adapterGuid":Uuid::from_u128(1).to_string(),"seq":1,"generation":2});
    let parsed: Ticket = serde_json::from_value(base.clone()).unwrap();
    assert_eq!(parsed.adapter().unwrap().as_u128(), 1);
    for (key, value) in [
        ("job", json!("Link")),
        ("seq", json!(-1)),
        ("generation", json!(1.2)),
        ("adapter_guid", json!("anything")),
    ] {
        let mut input = base.clone();
        input[key] = value;
        assert!(serde_json::from_value::<Ticket>(input).is_err());
    }
}
