//! 同目录暂存与替换，供完整文档的持久化使用。

use std::fmt;
use std::fs::{self, OpenOptions};
use std::io::{self, Read};
use std::path::Path;

#[derive(Debug)]
pub(crate) enum ReplaceError {
    Stage(io::Error),
    Replace(io::Error),
}

impl fmt::Display for ReplaceError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Stage(error) | Self::Replace(error) => error.fmt(formatter),
        }
    }
}

/// 将完整内容写入同目录的独立临时文件，然后替换目标。
pub(crate) fn replace(path: &Path, mut source: impl Read) -> Result<(), ReplaceError> {
    let temporary = path.with_file_name(format!(".kisaki-{}.tmp", uuid::Uuid::new_v4().simple()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(ReplaceError::Stage)?;
    let staged = io::copy(&mut source, &mut file).map_err(ReplaceError::Stage);
    drop(file);

    // Windows 需要先关闭临时文件句柄。直接更名保留失败前的目标文件。
    let result = staged.and_then(|_| fs::rename(&temporary, path).map_err(ReplaceError::Replace));
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    #[test]
    fn incomplete_source_leaves_existing_file_and_cleans_up_temporary_file() {
        struct BrokenRead;

        impl Read for BrokenRead {
            fn read(&mut self, _buffer: &mut [u8]) -> io::Result<usize> {
                Err(io::Error::other("测试数据读取中断"))
            }
        }

        let root = TempDir::new();
        let path = root.path().join("state.json");
        fs::write(&path, "原文件").unwrap();
        let source = io::Cursor::new("部分新内容".as_bytes()).chain(BrokenRead);

        assert!(matches!(
            replace(&path, source),
            Err(ReplaceError::Stage(_))
        ));
        assert_eq!(fs::read_to_string(path).unwrap(), "原文件");
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }
}
