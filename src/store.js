import fs from 'fs-extra';
import path from 'path';
import Database from 'better-sqlite3';
import { parse } from './schema.js';

/**
 * Findings store.
 *
 * The report is a *view* over this database, never the source of truth. That
 * is what makes deduplication, computed verdicts and revision diffs possible.
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS papers (
  id          TEXT NOT NULL,
  version     INTEGER NOT NULL,
  source      TEXT NOT NULL,
  source_ref  TEXT NOT NULL,
  title       TEXT,
  text        TEXT NOT NULL,
  sections    TEXT NOT NULL,
  refs        TEXT NOT NULL,
  ingested_at TEXT NOT NULL,
  PRIMARY KEY (id, version)
);

CREATE TABLE IF NOT EXISTS findings (
  id           TEXT PRIMARY KEY,
  paper_id     TEXT NOT NULL,
  version      INTEGER NOT NULL,
  rule_id      TEXT NOT NULL,
  layer        TEXT NOT NULL,
  category     TEXT NOT NULL,
  severity     TEXT NOT NULL,
  status       TEXT NOT NULL,
  span         TEXT,
  reported     TEXT,
  recomputed   TEXT,
  evidence     TEXT NOT NULL,
  explanation  TEXT,
  confidence   REAL,
  agent_id     TEXT,
  round        INTEGER,
  created_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_findings_paper ON findings (paper_id, version);
CREATE INDEX IF NOT EXISTS idx_findings_rule  ON findings (rule_id);
CREATE INDEX IF NOT EXISTS idx_findings_layer ON findings (layer);

CREATE TABLE IF NOT EXISTS runs (
  id            TEXT PRIMARY KEY,
  paper_id      TEXT NOT NULL,
  phase         TEXT NOT NULL,
  config        TEXT NOT NULL,
  started_at    TEXT NOT NULL,
  finished_at   TEXT NOT NULL,
  tokens_in     INTEGER NOT NULL,
  tokens_out    INTEGER NOT NULL,
  cost_usd      REAL NOT NULL,
  latency_ms    INTEGER NOT NULL,
  finding_count INTEGER NOT NULL,
  status        TEXT NOT NULL
);
`;

/**
 * Open (or create) a store. Defaults to in-memory, which is what tests want.
 */
export function openStore(file = ':memory:') {
  if (file !== ':memory:') {
    fs.ensureDirSync(path.dirname(path.resolve(file)));
  }

  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);

  const stmt = {
    upsertPaper: db.prepare(`
      INSERT INTO papers (id, version, source, source_ref, title, text, sections, refs, ingested_at)
      VALUES (@id, @version, @source, @sourceRef, @title, @text, @sections, @refs, @ingestedAt)
      ON CONFLICT (id, version) DO UPDATE SET
        source = excluded.source, source_ref = excluded.source_ref, title = excluded.title,
        text = excluded.text, sections = excluded.sections, refs = excluded.refs,
        ingested_at = excluded.ingested_at
    `),
    getPaper: db.prepare('SELECT * FROM papers WHERE id = ? AND version = ?'),
    insertFinding: db.prepare(`
      INSERT OR REPLACE INTO findings
        (id, paper_id, version, rule_id, layer, category, severity, status, span,
         reported, recomputed, evidence, explanation, confidence, agent_id, round, created_at)
      VALUES
        (@id, @paperId, @version, @ruleId, @layer, @category, @severity, @status, @span,
         @reported, @recomputed, @evidence, @explanation, @confidence, @agentId, @round, @createdAt)
    `),
    insertRun: db.prepare(`
      INSERT OR REPLACE INTO runs
        (id, paper_id, phase, config, started_at, finished_at, tokens_in, tokens_out,
         cost_usd, latency_ms, finding_count, status)
      VALUES
        (@id, @paperId, @phase, @config, @startedAt, @finishedAt, @tokensIn, @tokensOut,
         @costUsd, @latencyMs, @findingCount, @status)
    `),
  };

  return {
    db,

    upsertPaper(paper) {
      const p = parse('paper', paper);
      stmt.upsertPaper.run({
        id: p.id,
        version: p.version,
        source: p.source,
        sourceRef: p.sourceRef,
        title: p.title ?? null,
        text: p.text,
        sections: JSON.stringify(p.sections),
        refs: JSON.stringify(p.references),
        ingestedAt: p.ingestedAt,
      });
      return p;
    },

    getPaper(id, version = 1) {
      const row = stmt.getPaper.get(id, version);
      if (!row) return null;
      return {
        id: row.id,
        version: row.version,
        source: row.source,
        sourceRef: row.source_ref,
        title: row.title ?? undefined,
        text: row.text,
        sections: JSON.parse(row.sections),
        references: JSON.parse(row.refs),
        ingestedAt: row.ingested_at,
      };
    },

    insertFinding(finding) {
      const f = parse('finding', finding);
      stmt.insertFinding.run({
        id: f.id,
        paperId: f.paperId,
        version: f.version,
        ruleId: f.ruleId,
        layer: f.layer,
        category: f.category,
        severity: f.severity,
        status: f.status,
        span: f.span ? JSON.stringify(f.span) : null,
        reported: f.reported ?? null,
        recomputed: f.recomputed ?? null,
        evidence: JSON.stringify(f.evidence ?? []),
        explanation: f.explanation ?? null,
        confidence: f.confidence ?? null,
        agentId: f.agentId ?? null,
        round: f.round ?? null,
        createdAt: f.createdAt,
      });
      return f;
    },

    insertFindings(findings) {
      const tx = db.transaction(list => list.map(f => this.insertFinding(f)));
      return tx(findings);
    },

    listFindings({ paperId, version, layer, status, ruleId } = {}) {
      const clauses = [];
      const args = [];
      if (paperId !== undefined) { clauses.push('paper_id = ?'); args.push(paperId); }
      if (version !== undefined) { clauses.push('version = ?'); args.push(version); }
      if (layer !== undefined) { clauses.push('layer = ?'); args.push(layer); }
      if (status !== undefined) { clauses.push('status = ?'); args.push(status); }
      if (ruleId !== undefined) { clauses.push('rule_id = ?'); args.push(ruleId); }

      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const rows = db.prepare(`SELECT * FROM findings ${where} ORDER BY created_at, id`).all(...args);
      return rows.map(rowToFinding);
    },

    severityCounts({ paperId, version } = {}) {
      const rows = db.prepare(`
        SELECT severity, COUNT(*) AS count FROM findings
        WHERE paper_id = ? AND version = ?
        GROUP BY severity
      `).all(paperId, version);
      return Object.fromEntries(rows.map(r => [r.severity, r.count]));
    },

    insertRun(run) {
      const r = parse('run', run);
      stmt.insertRun.run({
        id: r.id,
        paperId: r.paperId,
        phase: r.phase,
        config: JSON.stringify(r.config),
        startedAt: r.startedAt,
        finishedAt: r.finishedAt,
        tokensIn: r.tokensIn,
        tokensOut: r.tokensOut,
        costUsd: r.costUsd,
        latencyMs: r.latencyMs,
        findingCount: r.findingCount,
        status: r.status,
      });
      return r;
    },

    listRuns(paperId) {
      return db.prepare('SELECT * FROM runs WHERE paper_id = ? ORDER BY started_at').all(paperId);
    },

    close() {
      db.close();
    },
  };
}

function rowToFinding(row) {
  return {
    id: row.id,
    paperId: row.paper_id,
    version: row.version,
    ruleId: row.rule_id,
    layer: row.layer,
    category: row.category,
    severity: row.severity,
    status: row.status,
    span: row.span ? JSON.parse(row.span) : undefined,
    reported: row.reported ?? undefined,
    recomputed: row.recomputed ?? undefined,
    evidence: JSON.parse(row.evidence),
    explanation: row.explanation ?? undefined,
    confidence: row.confidence ?? undefined,
    agentId: row.agent_id ?? undefined,
    round: row.round ?? undefined,
    createdAt: row.created_at,
  };
}
