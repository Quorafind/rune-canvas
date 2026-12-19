use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};

struct Entry<T> {
    texture: T,
    bytes: usize,
    last_visible: u64,
}

/// 按最后可见时间回收屏外纹理。预算是软上限，可见项始终受到保护。
///
/// 每帧先调用 [Self::set_visible]，再插入上传成功的新纹理。加载中、降级中
/// 或解码失败时无需任何操作，旧句柄仍然有效。
pub struct TexturePool<T> {
    entries: HashMap<PathBuf, Entry<T>>,
    visible: HashMap<PathBuf, u64>,
    cold: BTreeSet<(u64, PathBuf)>,
    tick: u64,
    used: usize,
    budget: usize,
}

impl<T> TexturePool<T> {
    pub fn new(budget_bytes: usize) -> Self {
        Self {
            entries: HashMap::new(),
            visible: HashMap::new(),
            cold: BTreeSet::new(),
            tick: 0,
            used: 0,
            budget: budget_bytes,
        }
    }

    pub fn set_visible(&mut self, paths: impl IntoIterator<Item = impl AsRef<Path>>) {
        // 用轮次标记保留上次的键。相机移动时只为进出视口的路径分配内存。
        self.tick = self.tick.wrapping_add(1);
        for path in paths {
            let path = path.as_ref();
            if let Some(tick) = self.visible.get_mut(path) {
                *tick = self.tick;
                continue;
            }
            if let Some(entry) = self.entries.get(path) {
                self.cold.remove(&(entry.last_visible, path.to_owned()));
            }
            self.visible.insert(path.to_owned(), self.tick);
        }
        self.visible.retain(|path, tick| {
            if *tick == self.tick {
                return true;
            }
            if let Some(entry) = self.entries.get_mut(path) {
                entry.last_visible = self.tick;
                self.cold.insert((self.tick, path.clone()));
            }
            false
        });
        self.trim();
    }

    /// 同一来源替换时只计新纹理的大小，包括复用同一个 GPU 句柄时。
    pub fn insert(&mut self, path: PathBuf, texture: T, bytes: usize) {
        let entry = Entry {
            texture,
            bytes,
            last_visible: self.tick,
        };
        let visible = self.visible.contains_key(&path);
        let old = if visible {
            self.entries.insert(path, entry)
        } else {
            let old = self.entries.insert(path.clone(), entry);
            if let Some(old) = &old {
                self.cold.remove(&(old.last_visible, path.clone()));
            }
            self.cold.insert((self.tick, path));
            old
        };
        if let Some(old) = old {
            self.used -= old.bytes;
        }
        self.used += bytes;
        self.trim();
    }

    pub fn get(&self, path: &Path) -> Option<&T> {
        self.entries.get(path).map(|entry| &entry.texture)
    }

    pub fn get_mut(&mut self, path: &Path) -> Option<&mut T> {
        self.entries.get_mut(path).map(|entry| &mut entry.texture)
    }

    pub fn used_bytes(&self) -> usize {
        self.used
    }

    fn trim(&mut self) {
        while self.used > self.budget {
            let Some((_, path)) = self.cold.pop_first() else {
                break;
            };
            if let Some(entry) = self.entries.remove(&path) {
                self.used -= entry.bytes;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn visible_over_budget_survives_until_unpinned() {
        let mut pool = TexturePool::new(8);
        let a = PathBuf::from("a");
        let b = PathBuf::from("b");
        pool.set_visible([a.clone(), b.clone()]);
        pool.insert(a.clone(), 1, 16);
        pool.insert(b.clone(), 2, 4);
        assert_eq!(pool.used_bytes(), 20);
        assert_eq!(pool.get(&a), Some(&1));
        pool.insert(a.clone(), 3, 12);
        assert_eq!(pool.used_bytes(), 16);
        pool.set_visible([a.clone()]);
        assert_eq!(pool.get(&b), None);
        assert_eq!(pool.get(&a), Some(&3));
        pool.set_visible(std::iter::empty::<&Path>());
        assert_eq!(pool.used_bytes(), 0);
    }

    #[test]
    fn refocused_texture_is_removed_from_eviction_queue() {
        let mut pool = TexturePool::new(2);
        let [a, b, c] = ["a", "b", "c"].map(PathBuf::from);
        pool.set_visible([a.clone(), b.clone()]);
        pool.insert(a.clone(), 'a', 1);
        pool.insert(b.clone(), 'b', 1);
        pool.set_visible([b.clone()]);
        pool.set_visible([a.clone(), c.clone()]);
        pool.insert(c, 'c', 1);
        assert_eq!(pool.get(&b), None);
        *pool.get_mut(&a).unwrap() = 'A';
        assert_eq!(pool.get(&a), Some(&'A'));
    }
}
