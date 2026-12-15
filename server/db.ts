import fs from "node:fs";
import path from "node:path";
import { Database, type Connection, type Row } from "@relate/relate";

export const DATA_DIR = path.resolve(process.env.KO_DATA_DIR ?? "./data");
export const PDF_DIR = path.join(DATA_DIR, "pdfs");
export const REF_DIR = path.join(DATA_DIR, "references");
fs.mkdirSync(PDF_DIR, { recursive: true });
fs.mkdirSync(REF_DIR, { recursive: true });

const db = Database.open(path.join(DATA_DIR, "knowledge.rl"));
const conn: Connection = db.connect();

/** Run one Cypher statement and return its rows. */
export function q<T = Row>(cypher: string, params: Record<string, unknown> = {}): T[] {
  return conn.query(cypher, params as never).rows as T[];
}

export function q1<T = Row>(cypher: string, params: Record<string, unknown> = {}): T | undefined {
  return q<T>(cypher, params)[0];
}

/** Run several statements in one transaction, then flush to disk. */
export function tx<T>(fn: () => T): T {
  conn.begin();
  try {
    const out = fn();
    conn.commit();
    db.checkpoint();
    return out;
  } catch (err) {
    conn.rollback();
    throw err;
  }
}

export function checkpoint() {
  db.checkpoint();
}

const SCHEMA = [
  "CREATE CONSTRAINT source_id IF NOT EXISTS FOR (n:Source) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT concept_key IF NOT EXISTS FOR (n:Concept) REQUIRE n.key IS UNIQUE",
  "CREATE CONSTRAINT section_id IF NOT EXISTS FOR (n:Section) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT claim_id IF NOT EXISTS FOR (n:Claim) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT note_id IF NOT EXISTS FOR (n:Note) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT reference_id IF NOT EXISTS FOR (n:Reference) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT chunk_id IF NOT EXISTS FOR (n:Chunk) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT attempt_id IF NOT EXISTS FOR (n:Attempt) REQUIRE n.id IS UNIQUE",
];
for (const stmt of SCHEMA) conn.query(stmt);
conn.query("MERGE (p:Profile {id: 'me'}) ON CREATE SET p.background = ''");
db.checkpoint();
