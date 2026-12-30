"""SQLite schema initialization matching SPEC.md section 7.2."""

from __future__ import annotations

from organon.db.connection import Database

CORE_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS kb_categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS source_documents (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    file_path TEXT NOT NULL,
    parser_type TEXT NOT NULL DEFAULT 'pymupdf',
    status TEXT NOT NULL DEFAULT 'ready',
    toc_json TEXT NOT NULL DEFAULT '[]',
    page_count INTEGER NOT NULL DEFAULT 0,
    embedding_model TEXT NOT NULL DEFAULT '',
    embedding_dim INTEGER NOT NULL DEFAULT 0,
    category_id TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (category_id) REFERENCES kb_categories(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS doc_chunks (
    id TEXT PRIMARY KEY,
    doc_id TEXT NOT NULL,
    chunk_index INTEGER NOT NULL,
    page_start INTEGER NOT NULL DEFAULT 1,
    page_end INTEGER NOT NULL DEFAULT 1,
    heading_path TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL,
    meta_json TEXT NOT NULL DEFAULT '{}',
    FOREIGN KEY (doc_id) REFERENCES source_documents(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_doc_chunks_doc_id ON doc_chunks(doc_id, chunk_index);

CREATE VIRTUAL TABLE IF NOT EXISTS doc_chunks_fts USING fts5(
    chunk_id UNINDEXED,
    doc_id UNINDEXED,
    heading_path,
    content,
    tokenize = 'unicode61'
);

CREATE TRIGGER IF NOT EXISTS trg_doc_chunks_ai AFTER INSERT ON doc_chunks BEGIN
    INSERT INTO doc_chunks_fts(chunk_id, doc_id, heading_path, content)
    VALUES (new.id, new.doc_id, new.heading_path, new.content);
END;

CREATE TRIGGER IF NOT EXISTS trg_doc_chunks_ad AFTER DELETE ON doc_chunks BEGIN
    DELETE FROM doc_chunks_fts WHERE chunk_id = old.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_doc_chunks_au AFTER UPDATE ON doc_chunks BEGIN
    DELETE FROM doc_chunks_fts WHERE chunk_id = old.id;
    INSERT INTO doc_chunks_fts(chunk_id, doc_id, heading_path, content)
    VALUES (new.id, new.doc_id, new.heading_path, new.content);
END;

CREATE TABLE IF NOT EXISTS courses (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    brief TEXT NOT NULL DEFAULT '',
    overview_md TEXT NOT NULL DEFAULT '',
    mounted_doc_ids_json TEXT NOT NULL DEFAULT '[]',
    mounted_category_ids_json TEXT NOT NULL DEFAULT '[]',
    tags_json TEXT NOT NULL DEFAULT '[]',
    difficulty TEXT NOT NULL DEFAULT 'intermediate',
    settings_json TEXT NOT NULL DEFAULT '{}',
    outline_status TEXT NOT NULL DEFAULT 'draft',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chapters (
    id TEXT PRIMARY KEY,
    course_id TEXT NOT NULL,
    chapter_number INTEGER NOT NULL,
    title TEXT NOT NULL,
    summary_md TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'planned',
    quiz_preset_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL,
    FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_chapters_course ON chapters(course_id, chapter_number);

CREATE TABLE IF NOT EXISTS chapter_blocks (
    id TEXT PRIMARY KEY,
    chapter_id TEXT NOT NULL,
    ord INTEGER NOT NULL,
    block_type TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    meta_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL,
    FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_chapter_blocks_chapter ON chapter_blocks(chapter_id, ord);

CREATE TABLE IF NOT EXISTS idea_annotations (
    id TEXT PRIMARY KEY,
    course_id TEXT NOT NULL,
    source_type TEXT NOT NULL,
    chapter_id TEXT,
    block_id TEXT,
    anchor_json TEXT,
    quote_text TEXT NOT NULL DEFAULT '',
    content_md TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ideas_course ON idea_annotations(course_id, chapter_id);

CREATE TABLE IF NOT EXISTS question_units (
    id TEXT PRIMARY KEY,
    course_id TEXT NOT NULL,
    chapter_id TEXT,
    chapter_number INTEGER NOT NULL DEFAULT 0,
    round_number INTEGER NOT NULL DEFAULT 1,
    question_type TEXT NOT NULL DEFAULT 'problem',
    title TEXT NOT NULL DEFAULT '',
    difficulty TEXT NOT NULL DEFAULT 'medium',
    status TEXT NOT NULL DEFAULT 'todo',
    flagged INTEGER NOT NULL DEFAULT 0,
    answer_revealed INTEGER NOT NULL DEFAULT 0,
    knowledge_points_json TEXT NOT NULL DEFAULT '[]',
    extra_meta_json TEXT NOT NULL DEFAULT '{}',
    blocks_json TEXT NOT NULL DEFAULT '[]',
    review_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL,
    FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS vec_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def init_db(db: Database) -> None:
    """Create all core tables, indexes, FTS5 triggers, and apply safe migrations."""
    with db.session() as conn:
        conn.executescript(CORE_SCHEMA_SQL)
        # Safe additive migrations for existing local databases
        doc_cols = {
            r["name"] for r in conn.execute("PRAGMA table_info(source_documents)").fetchall()
        }
        if "category_id" not in doc_cols:
            conn.execute(
                "ALTER TABLE source_documents ADD COLUMN category_id TEXT "
                "REFERENCES kb_categories(id) ON DELETE SET NULL"
            )
        course_cols = {
            r["name"] for r in conn.execute("PRAGMA table_info(courses)").fetchall()
        }
        if "mounted_category_ids_json" not in course_cols:
            conn.execute(
                "ALTER TABLE courses ADD COLUMN mounted_category_ids_json "
                "TEXT NOT NULL DEFAULT '[]'"
            )
        if "tags_json" not in course_cols:
            conn.execute(
                "ALTER TABLE courses ADD COLUMN tags_json "
                "TEXT NOT NULL DEFAULT '[]'"
            )
        if "difficulty" not in course_cols:
            conn.execute(
                "ALTER TABLE courses ADD COLUMN difficulty "
                "TEXT NOT NULL DEFAULT 'intermediate'"
            )
        chapter_cols = {
            r["name"] for r in conn.execute("PRAGMA table_info(chapters)").fetchall()
        }
        if "quiz_preset_json" not in chapter_cols:
            conn.execute(
                "ALTER TABLE chapters ADD COLUMN quiz_preset_json "
                "TEXT NOT NULL DEFAULT '{}'"
            )
        q_cols = {
            r["name"] for r in conn.execute("PRAGMA table_info(question_units)").fetchall()
        }
        if "round_number" not in q_cols:
            conn.execute(
                "ALTER TABLE question_units ADD COLUMN round_number "
                "INTEGER NOT NULL DEFAULT 1"
            )
        if "question_type" not in q_cols:
            conn.execute(
                "ALTER TABLE question_units ADD COLUMN question_type "
                "TEXT NOT NULL DEFAULT 'problem'"
            )
        if "title" not in q_cols:
            conn.execute(
                "ALTER TABLE question_units ADD COLUMN title "
                "TEXT NOT NULL DEFAULT ''"
            )

        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_questions_filter ON question_units("
            "course_id, chapter_id, round_number, question_type, difficulty, status, flagged)"
        )


def ensure_vec_table(db: Database, dim: int) -> bool:
    """Create or recreate doc_chunks_vec matching the active embedding dimension."""
    if not db.vec_available or dim <= 0:
        return False
    with db.session() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT value FROM vec_meta WHERE key = 'dim'").fetchone()
        existing_dim = int(row["value"]) if row else 0
        if existing_dim != dim:
            exists = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE name='doc_chunks_vec'"
            ).fetchone()
            if exists and conn.execute("SELECT 1 FROM doc_chunks_vec LIMIT 1").fetchone():
                raise ValueError(
                    f"已有向量库为 {existing_dim} 维，新模型为 {dim} 维。"
                    "已保留原索引，请切回原模型或关闭向量嵌入后导入。"
                )
            conn.execute("DROP TABLE IF EXISTS doc_chunks_vec")
            conn.execute(
                f"CREATE VIRTUAL TABLE doc_chunks_vec USING vec0("
                f"chunk_id TEXT PRIMARY KEY, embedding float[{dim}])"
            )
            conn.execute(
                "INSERT OR REPLACE INTO vec_meta(key, value) VALUES ('dim', ?)",
                (str(dim),),
            )
    return True
