//! 桌面端画布历史版本持久化。按画布路径哈希分文件存放于本机应用数据目录，不污染画布所在目录。

use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use canvas_schema::Canvas;
use ink::Stroke;
use serde_json::{Value, json};
use tempfile::NamedTempFile;

pub const MAX_HISTORY: usize = 30;
static SEQUENCE: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HistorySource {
    Auto,
    Manual,
    Checkpoint,
    Backup,
}

impl HistorySource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Manual => "manual",
            Self::Checkpoint => "checkpoint",
            Self::Backup => "backup",
        }
    }

    pub fn parse(raw: &str) -> Self {
        match raw {
            "auto" => Self::Auto,
            "checkpoint" => Self::Checkpoint,
            "backup" => Self::Backup,
            _ => Self::Manual,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Auto => "自动保存",
            Self::Manual => "手动保存",
            Self::Checkpoint => "手动快照",
            Self::Backup => "回档前备份",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HistorySummary {
    pub nodes: usize,
    pub edges: usize,
    pub strokes: usize,
}

impl HistorySummary {
    pub fn from_board(canvas: &Canvas, strokes: &[Stroke]) -> Self {
        let edges = canvas
            .edges()
            .iter()
            .filter(|e| e.from_node != e.to_node)
            .count();
        Self {
            nodes: canvas.nodes().len(),
            edges,
            strokes: strokes.len(),
        }
    }

    pub fn format(&self) -> String {
        if self.strokes > 0 {
            format!(
                "{} 节点 · {} 连线 · {} 笔迹",
                self.nodes, self.edges, self.strokes
            )
        } else {
            format!("{} 节点 · {} 连线", self.nodes, self.edges)
        }
    }
}

#[derive(Clone, Debug)]
pub struct HistoryEntry {
    pub id: String,
    pub saved_at: u64,
    pub source: HistorySource,
    pub summary: HistorySummary,
    pub hash: String,
    pub canvas: Canvas,
    pub strokes: Vec<Stroke>,
}

impl HistoryEntry {
    fn to_json(&self) -> Result<Value, serde_json::Error> {
        Ok(json!({
            "id": self.id,
            "saved_at": self.saved_at,
            "source": self.source.as_str(),
            "summary": {
                "nodes": self.summary.nodes,
                "edges": self.summary.edges,
                "strokes": self.summary.strokes,
            },
            "hash": self.hash,
            "canvas": serde_json::to_value(&self.canvas)?,
            "strokes": serde_json::to_value(&self.strokes)?,
        }))
    }

    fn from_json(value: &Value) -> Option<Self> {
        let obj = value.as_object()?;
        let id = obj.get("id")?.as_str()?.to_owned();
        let saved_at = obj.get("saved_at").and_then(Value::as_u64).unwrap_or(0);
        let source = obj
            .get("source")
            .and_then(Value::as_str)
            .map(HistorySource::parse)
            .unwrap_or(HistorySource::Manual);
        let canvas: Canvas = serde_json::from_value(obj.get("canvas")?.clone()).ok()?;
        let strokes: Vec<Stroke> = obj
            .get("strokes")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        let summary = HistorySummary::from_board(&canvas, &strokes);
        let hash = obj
            .get("hash")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map_or_else(|| fingerprint(&canvas, &strokes), str::to_owned);
        Some(Self {
            id,
            saved_at,
            source,
            summary,
            hash,
            canvas,
            strokes,
        })
    }
}

pub struct HistoryStore {
    root: PathBuf,
    limit: usize,
}

impl Default for HistoryStore {
    fn default() -> Self {
        Self::new(default_root(), MAX_HISTORY)
    }
}

impl HistoryStore {
    pub fn new(root: PathBuf, limit: usize) -> Self {
        Self {
            root,
            limit: limit.max(1),
        }
    }

    fn file_for(&self, doc_path: &Path) -> PathBuf {
        let normalized = doc_path.to_string_lossy().to_lowercase();
        self.root.join(format!("{}.json", fnv64_hex(normalized.as_bytes())))
    }

    pub fn load(&self, doc_path: &Path) -> Vec<HistoryEntry> {
        let target = self.file_for(doc_path);
        let Ok(raw) = fs::read_to_string(&target) else {
            return Vec::new();
        };
        let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
            return Vec::new();
        };
        let Some(items) = parsed.get("entries").and_then(Value::as_array) else {
            return Vec::new();
        };
        items
            .iter()
            .filter_map(HistoryEntry::from_json)
            .take(self.limit)
            .collect()
    }

    pub fn make_entry(canvas: &Canvas, strokes: &[Stroke], source: HistorySource) -> HistoryEntry {
        let now = now_millis();
        let seq = SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let hash = fingerprint(canvas, strokes);
        HistoryEntry {
            id: format!("{now}-{seq}"),
            saved_at: now,
            source,
            summary: HistorySummary::from_board(canvas, strokes),
            hash,
            canvas: canvas.clone(),
            strokes: strokes.to_vec(),
        }
    }

    pub fn push_memory(
        &self,
        entries: &mut Vec<HistoryEntry>,
        canvas: &Canvas,
        strokes: &[Stroke],
        source: HistorySource,
    ) -> bool {
        let entry = Self::make_entry(canvas, strokes, source);
        if entries.first().is_some_and(|head| head.hash == entry.hash) {
            return false;
        }
        entries.insert(0, entry);
        entries.truncate(self.limit);
        true
    }

    pub fn record(
        &self,
        doc_path: &Path,
        canvas: &Canvas,
        strokes: &[Stroke],
        source: HistorySource,
    ) -> (Vec<HistoryEntry>, bool) {
        let mut entries = self.load(doc_path);
        let added = self.push_memory(&mut entries, canvas, strokes, source);
        if added {
            let _ = self.save_file(doc_path, &entries);
        }
        (entries, added)
    }

    pub fn remove(&self, doc_path: &Path, id: &str) -> Vec<HistoryEntry> {
        let mut entries = self.load(doc_path);
        let before = entries.len();
        entries.retain(|item| item.id != id);
        if entries.len() != before {
            let _ = self.save_file(doc_path, &entries);
        }
        entries
    }

    pub fn clear(&self, doc_path: &Path) {
        let _ = fs::remove_file(self.file_for(doc_path));
    }

    fn save_file(&self, doc_path: &Path, entries: &[HistoryEntry]) -> std::io::Result<()> {
        let target = self.file_for(doc_path);
        if entries.is_empty() {
            let _ = fs::remove_file(target);
            return Ok(());
        }
        fs::create_dir_all(&self.root)?;
        let encoded: Vec<Value> = entries
            .iter()
            .filter_map(|item| item.to_json().ok())
            .collect();
        let payload = serde_json::to_vec(&json!({
            "version": 1,
            "path": doc_path.to_string_lossy(),
            "entries": encoded,
        }))
        .map_err(std::io::Error::other)?;
        let mut temp = NamedTempFile::new_in(&self.root)?;
        temp.write_all(&payload)?;
        temp.as_file().sync_all()?;
        temp.persist(&target).map_err(|err| err.error)?;
        Ok(())
    }
}

pub fn format_relative_time(saved_at: u64) -> String {
    let now = now_millis();
    let diff = now.saturating_sub(saved_at) / 1000;
    if diff < 15 {
        "刚刚".into()
    } else if diff < 60 {
        format!("{diff} 秒前")
    } else if diff < 3600 {
        format!("{} 分钟前", diff / 60)
    } else if diff < 86_400 {
        format!("{} 小时前", diff / 3600)
    } else {
        format!("{} 天前", diff / 86_400)
    }
}

fn default_root() -> PathBuf {
    #[cfg(test)]
    {
        return std::env::temp_dir()
            .join("rune-canvas-test-history")
            .join(format!("pid-{}", std::process::id()));
    }
    #[cfg(not(test))]
    {
        if let Some(dir) = std::env::var_os("LOCALAPPDATA")
            .or_else(|| std::env::var_os("XDG_DATA_HOME"))
            .filter(|value| !value.is_empty())
        {
            return PathBuf::from(dir).join("RuneCanvas").join("history");
        }
        std::env::temp_dir().join("RuneCanvas").join("history")
    }
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

fn fnv64_hex(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

fn fingerprint(canvas: &Canvas, strokes: &[Stroke]) -> String {
    let c = serde_json::to_vec(canvas).unwrap_or_default();
    let s = serde_json::to_vec(strokes).unwrap_or_default();
    let mut buf = Vec::with_capacity(c.len() + s.len() + 1);
    buf.extend_from_slice(&c);
    buf.push(b'|');
    buf.extend_from_slice(&s);
    format!("{:x}-{}", buf.len(), fnv64_hex(&buf))
}

#[cfg(test)]
mod tests {
    use super::*;
    use canvas_schema::{Node, NodeKind};

    fn board(text: &str) -> Canvas {
        Canvas {
            nodes: Some(vec![Node::new(
                "n1",
                0,
                0,
                200,
                120,
                NodeKind::Text {
                    text: text.into(),
                },
            )]),
            ..Canvas::default()
        }
    }

    #[test]
    fn store_deduplicates_truncates_and_persists_entries() {
        let dir = tempfile::tempdir().unwrap();
        let store = HistoryStore::new(dir.path().to_path_buf(), 3);
        let doc = dir.path().join("demo.canvas");

        let (entries, added) = store.record(&doc, &board("v1"), &[], HistorySource::Manual);
        assert!(added && entries.len() == 1);
        let (entries, added) = store.record(&doc, &board("v1"), &[], HistorySource::Auto);
        assert!(!added && entries.len() == 1);

        for name in ["v2", "v3", "v4"] {
            let (_, added) = store.record(&doc, &board(name), &[], HistorySource::Auto);
            assert!(added);
        }
        let loaded = store.load(&doc);
        assert_eq!(loaded.len(), 3);
        let id = loaded[1].id.clone();
        let after = store.remove(&doc, &id);
        assert_eq!(after.len(), 2);
        store.clear(&doc);
        assert!(store.load(&doc).is_empty());
    }
}
