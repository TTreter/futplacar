use crate::models::{MatchState, SavedTeam};
use rusqlite::{params, Connection};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub struct Storage {
    conn: Mutex<Connection>,
    pub uploads_dir: PathBuf,
}

impl Storage {
    pub fn open(base_dir: &Path) -> Result<Self, String> {
        std::fs::create_dir_all(base_dir).map_err(|e| format!("Failed creating data dir: {e}"))?;
        let uploads_dir = base_dir.join("uploads");
        std::fs::create_dir_all(&uploads_dir)
            .map_err(|e| format!("Failed creating uploads dir: {e}"))?;

        let db_path = base_dir.join("futplacar.db");
        let conn = Connection::open(&db_path).map_err(|e| format!("SQLite open error: {e}"))?;

        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS kv_state (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS teams (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                json TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS match_history (
                id TEXT PRIMARY KEY,
                summary TEXT NOT NULL,
                json TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            ",
        )
        .map_err(|e| format!("SQLite schema error: {e}"))?;

        Ok(Self {
            conn: Mutex::new(conn),
            uploads_dir,
        })
    }

    pub fn load_match_state(&self) -> Option<MatchState> {
        let conn = self.conn.lock().ok()?;
        let mut stmt = conn
            .prepare("SELECT value FROM kv_state WHERE key = 'current_match'")
            .ok()?;
        let json: String = stmt.query_row([], |row| row.get(0)).ok()?;
        serde_json::from_str(&json).ok()
    }

    pub fn save_match_state(&self, state: &MatchState) -> Result<(), String> {
        let json = serde_json::to_string(state).map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().timestamp_millis();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO kv_state (key, value, updated_at) VALUES ('current_match', ?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![json, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_teams(&self) -> Result<Vec<SavedTeam>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT json FROM teams ORDER BY name ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        let mut teams = Vec::new();
        for r in rows.flatten() {
            if let Ok(team) = serde_json::from_str::<SavedTeam>(&r) {
                teams.push(team);
            }
        }
        Ok(teams)
    }

    pub fn upsert_team(&self, team: &SavedTeam) -> Result<(), String> {
        let json = serde_json::to_string(team).map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().timestamp_millis();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO teams (id, name, json, updated_at) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, json = excluded.json, updated_at = excluded.updated_at",
            params![team.id, team.name, json, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_team(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM teams WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn save_upload(&self, original_name: &str, bytes: &[u8]) -> Result<String, String> {
        let ext = Path::new(original_name)
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .filter(|e| matches!(e.as_str(), "png" | "jpg" | "jpeg" | "webp" | "svg" | "gif"))
            .unwrap_or_else(|| "png".to_string());
        let filename = format!("{}.{}", uuid::Uuid::new_v4(), ext);
        let full_path = self.uploads_dir.join(&filename);
        std::fs::write(&full_path, bytes).map_err(|e| format!("Failed saving upload: {e}"))?;
        Ok(format!("/uploads/{filename}"))
    }
}
