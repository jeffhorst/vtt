import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = path.resolve(process.cwd(), 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

export const PF1E_DB_PATH = path.join(DATA_DIR, 'pf1e.sqlite');
export const pf1eDb = new DatabaseSync(PF1E_DB_PATH);

pf1eDb.exec('PRAGMA journal_mode = WAL;');
pf1eDb.exec('PRAGMA busy_timeout = 5000;');
pf1eDb.exec('PRAGMA journal_size_limit = 33554432;');

pf1eDb.exec(`
  CREATE TABLE IF NOT EXISTS pf1e_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    subcategory TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    content_html TEXT NOT NULL DEFAULT '',
    structured_json TEXT NOT NULL DEFAULT '{}',
    source_path TEXT NOT NULL DEFAULT '',
    is_custom INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_pf1e_category ON pf1e_rules(category);
  CREATE INDEX IF NOT EXISTS idx_pf1e_title ON pf1e_rules(title);

  CREATE VIRTUAL TABLE IF NOT EXISTS pf1e_rules_fts USING fts5(
    title,
    category,
    summary,
    content=pf1e_rules,
    content_rowid=id
  );

  CREATE TRIGGER IF NOT EXISTS pf1e_rules_ai AFTER INSERT ON pf1e_rules BEGIN
    INSERT INTO pf1e_rules_fts(rowid, title, category, summary)
    VALUES (new.id, new.title, new.category, new.summary);
  END;

  CREATE TRIGGER IF NOT EXISTS pf1e_rules_ad AFTER DELETE ON pf1e_rules BEGIN
    INSERT INTO pf1e_rules_fts(pf1e_rules_fts, rowid, title, category, summary)
    VALUES ('delete', old.id, old.title, old.category, old.summary);
  END;

  DROP TRIGGER IF EXISTS pf1e_rules_au;
  CREATE TRIGGER pf1e_rules_au AFTER UPDATE OF title, category, summary ON pf1e_rules BEGIN
    INSERT INTO pf1e_rules_fts(pf1e_rules_fts, rowid, title, category, summary)
    VALUES ('delete', old.id, old.title, old.category, old.summary);
    INSERT INTO pf1e_rules_fts(rowid, title, category, summary)
    VALUES (new.id, new.title, new.category, new.summary);
  END;

  CREATE TABLE IF NOT EXISTS pf1e_codex_nodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_path TEXT NOT NULL,
    node_path TEXT UNIQUE NOT NULL,
    label TEXT NOT NULL,
    is_folder INTEGER NOT NULL DEFAULT 0,
    rule_id INTEGER,
    sort_order INTEGER NOT NULL DEFAULT 0,
    child_count INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_codex_parent ON pf1e_codex_nodes(parent_path, sort_order, label);
`);

function ensurePf1eColumn(table: string, col: string, ddl: string): void {
  const cols = pf1eDb.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string;
  }>;
  if (!cols.some((c) => c.name === col)) {
    pf1eDb.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl};`);
  }
}

ensurePf1eColumn('pf1e_rules', 'source_book', "TEXT NOT NULL DEFAULT ''");
ensurePf1eColumn('pf1e_rules', 'publisher', "TEXT NOT NULL DEFAULT 'Paizo'");
ensurePf1eColumn('pf1e_rules', 'tags_json', "TEXT NOT NULL DEFAULT '[]'");

pf1eDb.exec(`
  CREATE INDEX IF NOT EXISTS idx_pf1e_cat_pub ON pf1e_rules(category, publisher);
  CREATE INDEX IF NOT EXISTS idx_pf1e_source_book ON pf1e_rules(source_book);
`);

export function closePf1eDb(): void {
  try {
    pf1eDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // ignore checkpoint errors on shutdown
  }
  try {
    pf1eDb.close();
  } catch {
    // ignore close errors
  }
}
