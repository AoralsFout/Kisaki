//! v2 会话领域文档持久化及其薄命令适配器。
//!
//! 写入采用「临时文件 + 原子替换」，避免崩溃时留下半截 JSON。
//! 非 Tauri 环境的易失内存仓储由前端组合根装配。

use std::fs;
use std::sync::Arc;

use crate::app_paths::AppPaths;

use crate::atomic_file::{self, ReplaceError};

#[tauri::command]
pub(crate) fn sessions_v2_load(
    paths: tauri::State<'_, Arc<AppPaths>>,
) -> Result<Option<String>, String> {
    load(&paths)
}

#[tauri::command]
pub(crate) fn sessions_v2_save(
    window: tauri::WebviewWindow,
    paths: tauri::State<'_, Arc<AppPaths>>,
    data: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("只有主窗口可以保存会话".to_string());
    }
    save(&paths, &data)
}

#[tauri::command]
pub(crate) fn sessions_v2_clear(
    window: tauri::WebviewWindow,
    paths: tauri::State<'_, Arc<AppPaths>>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("只有主窗口可以清除会话".to_string());
    }
    clear(&paths)
}

/// 读取 v2 会话领域模型文件；不尝试解析或迁移旧 sessions.json。
pub(crate) fn load(paths: &AppPaths) -> Result<Option<String>, String> {
    match fs::read_to_string(paths.sessions_v2_file()) {
        Ok(data) => Ok(Some(data)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("读取 v2 会话文件失败: {error}")),
    }
}

/// 原子保存 v2 会话领域模型文件。schema 校验由领域适配器负责。
pub(crate) fn save(paths: &AppPaths, data: &str) -> Result<(), String> {
    let p = paths.sessions_v2_file();
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建会话目录失败: {}", e))?;
    }
    atomic_file::replace(&p, data.as_bytes()).map_err(|error| match error {
        ReplaceError::Stage(error) => format!("写入会话临时文件失败: {error}"),
        ReplaceError::Replace(error) => format!("写入会话文件失败: {error}"),
    })
}

pub(crate) fn clear(paths: &AppPaths) -> Result<(), String> {
    let p = paths.sessions_v2_file();
    if p.exists() {
        fs::remove_file(&p).map_err(|e| format!("删除 v2 会话文件失败: {}", e))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempAppPaths;

    const FIRST: &str = r#"{"schemaVersion":2,"currentSessionId":"a","sessions":[]}"#;
    const SECOND: &str = r#"{"schemaVersion":2,"currentSessionId":"b","sessions":[]}"#;

    #[test]
    fn first_load_is_empty_without_global_initialization() {
        let fixture = TempAppPaths::new();
        assert_eq!(load(fixture.paths()).unwrap(), None);
    }

    #[test]
    fn file_roundtrip_atomic_and_clear() {
        let fixture = TempAppPaths::new();
        let paths = fixture.paths();
        save(paths, FIRST).unwrap();
        assert_eq!(load(paths).unwrap().as_deref(), Some(FIRST));
        save(paths, SECOND).unwrap();
        assert_eq!(load(paths).unwrap().as_deref(), Some(SECOND));
        assert_eq!(fs::read_dir(paths.sessions_dir()).unwrap().count(), 1);
        clear(paths).unwrap();
        assert_eq!(load(paths).unwrap(), None);
    }

    #[test]
    fn independent_app_paths_do_not_share_session_writes_or_clears() {
        let first = TempAppPaths::new();
        let second = TempAppPaths::new();
        assert_ne!(first.root(), second.root());

        std::thread::scope(|scope| {
            scope.spawn(|| save(first.paths(), FIRST).unwrap());
            scope.spawn(|| save(second.paths(), SECOND).unwrap());
        });
        assert_eq!(load(first.paths()).unwrap().as_deref(), Some(FIRST));
        assert_eq!(load(second.paths()).unwrap().as_deref(), Some(SECOND));
        assert_eq!(
            fs::read_to_string(first.root().join("sessions/sessions-v2.json")).unwrap(),
            FIRST
        );
        assert_eq!(
            fs::read_to_string(second.root().join("sessions/sessions-v2.json")).unwrap(),
            SECOND
        );

        clear(first.paths()).unwrap();
        assert_eq!(load(first.paths()).unwrap(), None);
        assert_eq!(load(second.paths()).unwrap().as_deref(), Some(SECOND));
    }

    #[test]
    fn concurrent_saves_stage_separately_and_publish_complete_bytes() {
        let fixture = TempAppPaths::new();
        let paths = fixture.paths();
        let first = "第一份\n".repeat(65_536);
        let second = "第二份\n".repeat(65_536);
        let barrier = std::sync::Barrier::new(2);

        std::thread::scope(|scope| {
            scope.spawn(|| {
                barrier.wait();
                save(paths, &first).unwrap();
            });
            scope.spawn(|| {
                barrier.wait();
                save(paths, &second).unwrap();
            });
        });
        let result = load(paths).unwrap().unwrap();
        assert!(result == first || result == second);
        assert_eq!(fs::read_dir(paths.sessions_dir()).unwrap().count(), 1);
    }

    #[test]
    fn load_and_idempotent_clear_leave_legacy_sessions_untouched() {
        let fixture = TempAppPaths::new();
        let paths = fixture.paths();
        fs::write(paths.legacy_sessions_file(), "旧版会话").unwrap();
        assert_eq!(load(paths).unwrap(), None);
        clear(paths).unwrap();
        save(paths, FIRST).unwrap();
        clear(paths).unwrap();
        clear(paths).unwrap();
        assert_eq!(load(paths).unwrap(), None);
        assert_eq!(
            fs::read_to_string(paths.legacy_sessions_file()).unwrap(),
            "旧版会话"
        );
    }

    #[test]
    fn former_shared_temporary_path_does_not_block_save() {
        let fixture = TempAppPaths::new();
        let paths = fixture.paths();
        save(paths, FIRST).unwrap();
        let legacy_temporary = paths.sessions_v2_file().with_extension("json.tmp");
        fs::create_dir(&legacy_temporary).unwrap();

        save(paths, SECOND).unwrap();
        assert!(legacy_temporary.is_dir());
        assert_eq!(load(paths).unwrap().as_deref(), Some(SECOND));
    }

    #[test]
    fn failed_replacement_reports_an_error_without_removing_the_target() {
        let fixture = TempAppPaths::new();
        let paths = fixture.paths();
        fs::create_dir(paths.sessions_v2_file()).unwrap();

        let error = save(paths, FIRST).unwrap_err();
        assert!(error.contains("写入会话文件失败"), "{error}");
        assert!(paths.sessions_v2_file().is_dir());
        assert_eq!(fs::read_dir(paths.sessions_dir()).unwrap().count(), 1);
    }

    #[test]
    fn invalid_utf8_is_reported_instead_of_returned_as_missing_data() {
        let fixture = TempAppPaths::new();
        fs::write(fixture.paths().sessions_v2_file(), [0xff]).unwrap();

        let error = load(fixture.paths()).unwrap_err();
        assert!(error.contains("读取 v2 会话文件失败"), "{error}");
    }

    #[test]
    fn failed_clear_reports_an_error_without_removing_a_directory() {
        let fixture = TempAppPaths::new();
        let paths = fixture.paths();
        fs::create_dir(paths.sessions_v2_file()).unwrap();

        let error = clear(paths).unwrap_err();
        assert!(error.contains("删除 v2 会话文件失败"), "{error}");
        assert!(paths.sessions_v2_file().is_dir());
    }

    #[test]
    fn save_recreates_the_session_directory_and_preserves_payload_bytes() {
        let fixture = TempAppPaths::new();
        let paths = fixture.paths();
        fs::remove_dir(paths.sessions_dir()).unwrap();
        let payload = " {\n  \"schemaVersion\": 2, \"title\": \"会话\"\n}\n";

        save(paths, payload).unwrap();
        assert_eq!(load(paths).unwrap().as_deref(), Some(payload));
        assert_eq!(
            fs::read(paths.sessions_v2_file()).unwrap(),
            payload.as_bytes()
        );
    }
}
