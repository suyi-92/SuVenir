use std::{fs, path::Path, process::Command, sync::Arc};

use sudex_local_tools::LocalCodingToolProvider;
use sudex_protocol::{CreateThreadInput, WorkspaceScopeInput};
use sudex_runtime::{
    credentials::MemorySecretStore, tools::ToolProvider, SuDexRuntime, SuDexRuntimeConfig,
};
use tempfile::tempdir;

fn write_project(root: &Path, name: &str) {
    let skill = root.join(".claude/skills").join(name);
    fs::create_dir_all(&skill).unwrap();
    fs::write(
        skill.join("SKILL.md"),
        format!("---\nname: {name}\ndescription: Scope fixture\n---\n{name}"),
    )
    .unwrap();
    let commands = root.join(".claude/commands");
    fs::create_dir_all(&commands).unwrap();
    fs::write(commands.join(format!("{name}.md")), name).unwrap();
    fs::write(root.join("AGENTS.md"), name).unwrap();
    fs::write(root.join(format!("only-{name}.txt")), name).unwrap();
    let servers = serde_json::json!({"mcpServers": {(name): {"command": "fixture"}}});
    fs::write(root.join(".mcp.json"), servers.to_string()).unwrap();
}

#[test]
fn extensions_and_mentions_follow_thread_workspaces_and_managed_worktrees() {
    // This integration-test binary has its own process and an empty user configuration.
    let temp = tempdir().unwrap();
    let home = temp.path().join("home");
    fs::create_dir(&home).unwrap();
    std::env::set_var("USERPROFILE", &home);
    std::env::set_var("HOME", &home);
    std::env::set_var("CODEX_HOME", home.join(".codex"));

    let a = temp.path().join("A");
    let b = temp.path().join("B");
    write_project(&a, "alpha");
    write_project(&b, "beta");
    for args in [
        vec!["init"],
        vec![
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.test",
            "commit",
            "--allow-empty",
            "-m",
            "base",
        ],
    ] {
        let output = Command::new("git")
            .args(args)
            .current_dir(&b)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    let tools = Arc::new(LocalCodingToolProvider::new(Some(a.clone())));
    let runtime = SuDexRuntime::open_with_config(
        &temp.path().join("history.sqlite3"),
        SuDexRuntimeConfig {
            shared_providers_path: None,
            extensions_path: Some(temp.path().join("extensions.json")),
            global_skill_roots: Some(Vec::new()),
            worktrees_dir: Some(temp.path().join("worktrees")),
        },
        Arc::new(MemorySecretStore::new()),
        tools.clone(),
    )
    .unwrap();
    assert_eq!(
        runtime.list_workspace_files("only-", 10).unwrap(),
        ["only-alpha.txt"]
    );
    for (name, isolate) in [("beta", false), ("worktree", true)] {
        let thread = runtime
            .create_thread(CreateThreadInput {
                workspace_root: Some(b.to_str().unwrap().into()),
                isolate_worktree: isolate,
                ..Default::default()
            })
            .unwrap();
        let ws = thread.workspace_root.as_deref().unwrap();
        if isolate {
            assert_ne!(
                Path::new(ws).canonicalize().unwrap(),
                b.canonicalize().unwrap()
            );
            write_project(Path::new(ws), name);
        }
        let mut scope = WorkspaceScopeInput {
            thread_id: Some(thread.id),
            workspace_root: Some(" ".into()),
        };
        let files = runtime
            .list_workspace_files_in_scope("only-", 10, Some(scope.clone()))
            .unwrap();
        assert_eq!(files, [format!("only-{name}.txt")]);
        assert_eq!(
            tools
                .resolve_referenced_file_in(Some(ws), &files[0])
                .unwrap()
                .1,
            name
        );

        let overview = runtime.list_skills_in_scope(Some(scope.clone())).unwrap();
        assert_eq!(overview.commands.len(), 1);
        assert_eq!(overview.commands[0].name, name);
        let skill = overview.skills.iter().find(|s| s.name == name).unwrap();
        let toggled = runtime
            .set_skill_enabled_in_scope(&skill.id, false, Some(scope.clone()))
            .unwrap();
        assert!(toggled
            .skills
            .iter()
            .any(|s| s.id == skill.id && !s.enabled));

        let rules = runtime
            .list_prompts_in_scope(Some(scope.clone()))
            .unwrap()
            .project_rules;
        assert_eq!(rules, overview.project_rules);
        assert_eq!(fs::read_to_string(&rules[0].path).unwrap(), name);
        let imported = runtime
            .import_codex_mcp_in_scope(Some(scope.clone()))
            .unwrap();
        assert_eq!(imported.imported_server_ids, [format!("codex-{name}")]);
        scope.workspace_root = Some(a.to_str().unwrap().into());
        assert_eq!(
            runtime
                .list_workspace_files_in_scope("only-", 10, Some(scope))
                .unwrap(),
            ["only-alpha.txt"]
        );
    }
}
