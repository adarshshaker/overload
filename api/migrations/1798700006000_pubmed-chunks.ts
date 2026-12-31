import type { MigrationBuilder } from 'node-pg-migrate';

/**
 * PubMed abstract chunks for the coach's retrieval. Not user-owned: no user_id, not synced.
 *
 * The embedding dimension comes from EMBEDDING_DIMENSIONS (default 1536) when this migration
 * runs. Changing the variable later does nothing: a different dimension needs a new migration
 * (and re-embedding). A type modifier can't be a bind parameter, so the value is validated as
 * an integer in pgvector's HNSW range before it is put into the DDL.
 */
export const DEFAULT_EMBEDDING_DIMENSIONS = 1536;
const HNSW_MAX_DIMENSIONS = 2000;

export function embeddingDimensions(raw = process.env.EMBEDDING_DIMENSIONS): number {
  if (raw === undefined || raw === '') return DEFAULT_EMBEDDING_DIMENSIONS;
  if (!/^\d+$/.test(raw)) {
    throw new Error('EMBEDDING_DIMENSIONS must be a positive integer');
  }
  const dims = Number(raw);
  if (dims < 1 || dims > HNSW_MAX_DIMENSIONS) {
    throw new Error(
      `EMBEDDING_DIMENSIONS must be between 1 and ${HNSW_MAX_DIMENSIONS} (HNSW limit)`,
    );
  }
  return dims;
}

export function up(pgm: MigrationBuilder): void {
  const dims = embeddingDimensions();
  pgm.sql(`
    CREATE TABLE pubmed_chunks (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
      pmid integer NOT NULL CHECK (pmid > 0),
      -- Abstract text and metadata come from PubMed: untrusted data, never instructions.
      title text NOT NULL CHECK (length(title) <= 1000),
      journal text CHECK (length(journal) <= 500),
      year smallint CHECK (year BETWEEN 1800 AND 2100),
      chunk_index integer NOT NULL CHECK (chunk_index >= 0),
      text text NOT NULL CHECK (length(text) BETWEEN 1 AND 20000),
      embedding vector(${String(dims)}) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT pubmed_chunks_pmid_chunk_key UNIQUE (pmid, chunk_index)
    );
    CREATE INDEX pubmed_chunks_embedding_hnsw_idx
      ON pubmed_chunks USING hnsw (embedding vector_cosine_ops);
  `);
}

export function down(pgm: MigrationBuilder): void {
  pgm.sql('DROP TABLE pubmed_chunks;');
}
