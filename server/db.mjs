import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { defaultDataDir } from './config.mjs';

const now = () => new Date().toISOString();
function invalid(message, statusCode = 400) {
  throw Object.assign(new Error(message), { statusCode });
}
function string(value, required = false) {
  if (typeof value !== 'string' || (required && !value.trim())) invalid('Expected text');
  return value;
}
function normalize(row) {
  if (!row) return null;
  const result = {};
  for (const [key, value] of Object.entries(row)) {
    result[key.replace(/_([a-z])/g, (_, c) => c.toUpperCase())] =
      (key === 'done' || key === 'pinned') ? Boolean(value) : value;
  }
  return result;
}

export function createDb({ dataDir = defaultDataDir } = {}) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const sql = new DatabaseSync(join(dataDir, 'symhub.sqlite'));
  sql.exec('PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  sql.exec([
    'CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(doc_id UNINDEXED, kind UNINDEXED, provider UNINDEXED, title, body, updated_at UNINDEXED)',
    'CREATE TABLE IF NOT EXISTS todos (id TEXT PRIMARY KEY, text TEXT NOT NULL, done INTEGER NOT NULL, folder_path TEXT, linked_session TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL, pinned INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS clipboard_items (id TEXT PRIMARY KEY, text TEXT NOT NULL, source TEXT NOT NULL, created_at TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS ai_jobs (id TEXT PRIMARY KEY, provider TEXT NOT NULL, session_id TEXT, cwd TEXT, prompt TEXT NOT NULL, status TEXT NOT NULL, output TEXT, error TEXT, exit_code INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS kv_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)',
    'CREATE INDEX IF NOT EXISTS jobs_status ON ai_jobs(status, provider)',
    'CREATE INDEX IF NOT EXISTS clipboard_time ON clipboard_items(created_at DESC)',
  ].join(';\n'));
  const statements = new Map();
  function stmt(query) {
    if (!statements.has(query)) statements.set(query, sql.prepare(query));
    return statements.get(query);
  }
  const one = (query, ...params) => normalize(stmt(query).get(...params));
  const all = (query, ...params) => stmt(query).all(...params).map(normalize);
  function transaction(callback) {
    sql.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      sql.exec('COMMIT');
      return result;
    } catch (error) {
      sql.exec('ROLLBACK');
      throw error;
    }
  }

  // FTS5 has no unique constraint on doc_id. Use rowid for bulk changes
  // so a folder refresh needs only one scan of the unindexed metadata.
  function insertDocument({ id, kind, provider = 'local', title = '', body = '', updatedAt = now() }) {
    stmt('INSERT INTO memory_fts(doc_id,kind,provider,title,body,updated_at) VALUES(?,?,?,?,?,?)')
      .run(id, kind, provider, title, body, updatedAt);
  }
  function removeDocument({ id, kind, provider = 'local' }) {
    if (!sql.isOpen) return;
    stmt('DELETE FROM memory_fts WHERE doc_id=? AND kind=? AND provider=?').run(id, kind, provider);
  }
  function replaceDocument(document) {
    removeDocument(document);
    insertDocument(document);
  }
  function indexDocument(document) {
    if (sql.isOpen) transaction(() => replaceDocument(document));
  }
  function reindex(kind, provider, documents) {
    if (!sql.isOpen) return;
    transaction(() => {
      const old = new Map(stmt('SELECT rowid,doc_id,title,updated_at FROM memory_fts WHERE kind=? AND provider=?')
        .all(kind, provider).map(row => [row.doc_id, row]));
      const drop = row => stmt('DELETE FROM memory_fts WHERE rowid=?').run(row.rowid);
      for (const doc of documents) {
        const previous = old.get(doc.id);
        old.delete(doc.id);
        if (previous && previous.updated_at === doc.updatedAt && previous.title === doc.title) continue;
        if (previous) drop(previous);
        insertDocument({ ...doc, kind, provider });
      }
      for (const row of old.values()) drop(row);
    });
  }
  function search(input, limit = 50) {
    const q = string(input).replaceAll('\0', '').trim();
    if (!q) return [];
    if (q.length > 1024) invalid('Query too long');
    const fields = 'doc_id AS id, kind, provider, title, updated_at';
    let hits = [];
    // Quote each literal term. Operators, quotes and URL punctuation cannot
    // introduce FTS syntax. Use a literal substring for CJK and punctuation.
    const terms = q.match(/[\p{L}\p{N}\p{M}]+/gu);
    if (terms?.length && terms.length <= 32) {
      const match = terms.map(term => '"' + term + '"*').join(' AND ');
      try {
        hits = all('SELECT ' + fields + ", snippet(memory_fts,4,'','','…',24) AS snippet " +
          'FROM memory_fts WHERE memory_fts MATCH ? ORDER BY rank, updated_at DESC LIMIT ?', match, limit);
      } catch (error) { if (!/fts5|syntax/i.test(error.message)) throw error; }
    }
    if (hits.length && !/[^\p{L}\p{N}\s]|\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}/u.test(q)) return hits;
    const pattern = '%' + q.replace(/[!%_]/g, '!$&') + '%';
    const literal = all('SELECT ' + fields + ', substr(body,max(1,instr(body,?)-50),200) AS snippet ' +
      "FROM memory_fts WHERE title LIKE ? ESCAPE '!' OR body LIKE ? ESCAPE '!' ORDER BY updated_at DESC LIMIT ?",
      q, pattern, pattern, limit);
    const keys = new Set();
    return [...literal, ...hits].filter(row => {
      const key = JSON.stringify([row.kind, row.provider, row.id]);
      if (keys.has(key)) return false;
      keys.add(key);
      return true;
    }).slice(0, limit);
  }

  function saveTodo(input, id) {
    return transaction(() => {
      const old = id && one('SELECT * FROM todos WHERE id=?', id);
      if (id && !old) invalid('Todo not found', 404);
      const time = now();
      const todo = { text: '', done: false, folderPath: null, linkedSession: null, ...old, ...input };
      id ||= randomUUID();
      if (typeof todo.done !== 'boolean') invalid('Expected boolean done');
      stmt('INSERT OR REPLACE INTO todos VALUES(?,?,?,?,?,?,?)').run(
        id, string(todo.text, true), +todo.done, todo.folderPath == null ? null : string(todo.folderPath),
        todo.linkedSession == null ? null : string(todo.linkedSession), old?.createdAt ?? time, time);
      replaceDocument({ id, kind: 'todo', title: todo.text, body: todo.folderPath ?? '', updatedAt: time });
      return one('SELECT * FROM todos WHERE id=?', id);
    });
  }
  function saveNote(input, id = input.id) {
    return transaction(() => {
      const old = id && one('SELECT * FROM notes WHERE id=?', string(id, true));
      if (id && !old) invalid('Note not found', 404);
      const time = now();
      const note = { title: '', content: '', pinned: false, ...old, ...input };
      id ||= randomUUID();
      const content = string(note.content);
      const title = string(note.title).trim() || content.trim().split('\n')[0].slice(0, 80);
      if (!title || typeof note.pinned !== 'boolean') invalid('Invalid note');
      stmt('INSERT OR REPLACE INTO notes VALUES(?,?,?,?,?,?)').run(
        id, title, content, +note.pinned, old?.createdAt ?? time, time);
      replaceDocument({ id, kind: 'note', title, body: content, updatedAt: time });
      return one('SELECT * FROM notes WHERE id=?', id);
    });
  }
  function deleteItem(kind, id) {
    const table = new Map([['todo', 'todos'], ['note', 'notes'], ['clipboard', 'clipboard_items']]).get(kind);
    if (!table) invalid('Invalid collection');
    return transaction(() => {
      if (!stmt('DELETE FROM ' + table + ' WHERE id=?').run(id).changes) invalid('Item not found', 404);
      if (kind !== 'clipboard') removeDocument({ kind, id });
      return { ok: true, id };
    });
  }
  function saveClipboard({ text, source = 'web' }, id) {
    if (id) {
      if (!stmt('UPDATE clipboard_items SET text=?,source=? WHERE id=?').run(string(text), string(source), id).changes)
        invalid('Clipboard item not found', 404);
    } else {
      id = randomUUID();
      stmt('INSERT INTO clipboard_items VALUES(?,?,?,?)').run(id, string(text), string(source), now());
    }
    return one('SELECT * FROM clipboard_items WHERE id=?', id);
  }
  const listClipboard = (limit = 50) => all('SELECT * FROM clipboard_items ORDER BY created_at DESC,rowid DESC LIMIT ?', limit);
  const productivity = () => ({
    todos: all('SELECT * FROM todos ORDER BY done,updated_at DESC'),
    notes: all('SELECT * FROM notes ORDER BY pinned DESC,updated_at DESC'),
    clipboard: listClipboard(),
  });
  const counts = () => one("SELECT (SELECT count(*) FROM todos WHERE done=0) todos, " +
    "(SELECT count(*) FROM notes) notes, (SELECT count(*) FROM clipboard_items) clipboard, " +
    "(SELECT substr(text,1,100) FROM clipboard_items ORDER BY created_at DESC,rowid DESC LIMIT 1) preview, " +
    "(SELECT count(*) FROM ai_jobs WHERE status IN ('running','queued','pending')) running_jobs");

  const getJob = id => one('SELECT * FROM ai_jobs WHERE id=?', id);
  function createJob({ provider, sessionId = null, cwd = null, prompt, status = 'running' }) {
    const id = randomUUID(), time = now();
    stmt('INSERT INTO ai_jobs VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(
      id, provider, sessionId, cwd, prompt, status, '', '', null, time, time);
    return getJob(id);
  }
  function updateJob(id, patch) {
    if (!sql.isOpen) return null;
    const job = getJob(id);
    if (!job) invalid('Job not found', 404);
    const { status, output, error, exitCode, sessionId } = { ...job, ...patch };
    stmt('UPDATE ai_jobs SET status=?, output=?, error=?, exit_code=?, session_id=?, updated_at=? WHERE id=?')
      .run(status, output, error, exitCode ?? null, sessionId ?? null, now(), id);
    return getJob(id);
  }
  const listJobs = (limit = 50) => all('SELECT * FROM ai_jobs ORDER BY created_at DESC,rowid DESC LIMIT ?', limit);
  const runningSessionIds = provider => new Set(all(
    "SELECT session_id FROM ai_jobs WHERE provider=? AND session_id IS NOT NULL AND status IN ('running','queued','pending')",
    provider).map(job => job.sessionId));

  function getState(key, fallback = {}) {
    const row = stmt('SELECT value FROM kv_state WHERE key=?').get(key);
    return row ? JSON.parse(row.value) : fallback;
  }
  function setState(key, value) {
    stmt('INSERT OR REPLACE INTO kv_state VALUES(?,?,?)').run(key, JSON.stringify(value), now());
    return value;
  }
  function audit(entry) {
    if (sql.isOpen) transaction(() => setState('remote_audit', [{ ...entry, at: now() }, ...getState('remote_audit', [])].slice(0, 200)));
  }
  function smokeTest() {
    // Exercise write + MATCH on the actual index without persisting test data.
    const term = 'symhub' + randomUUID().replaceAll('-', '');
    sql.exec('SAVEPOINT smoke');
    try {
      insertDocument({ id: term, kind: 'smoke', title: term });
      const passed = search(term)[0]?.id === term;
      return { passed, status: passed ? 'ok' : 'failed', detail: 'SQLite WAL + FTS5 insert and search' };
    } finally { sql.exec('ROLLBACK TO smoke; RELEASE smoke'); }
  }
  return { close: () => sql.close(), indexDocument, removeDocument, reindex, search, saveTodo, saveNote,
    deleteItem, saveClipboard, listClipboard, productivity, counts, getJob, listJobs, createJob,
    updateJob, runningSessionIds, getState, setState, audit, smokeTest };
}
