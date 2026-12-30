-- Optional pilot only. Original document embeddings remain authoritative.
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
CREATE TABLE tacit_full.document_vectors (
  project_id bigint NOT NULL,
  document_id bigint PRIMARY KEY,
  embedding public.vector(384) NOT NULL,
  FOREIGN KEY(project_id,document_id) REFERENCES tacit_full.documents(project_id,id) ON DELETE CASCADE
);
CREATE FUNCTION tacit_full.invalidate_vector() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM tacit_full.document_vectors WHERE document_id=OLD.id AND project_id=OLD.project_id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invalidate_vector BEFORE UPDATE OF embedding_blob,embedding_text,project_id,id
ON tacit_full.documents FOR EACH ROW EXECUTE FUNCTION tacit_full.invalidate_vector();
