-- Install after postgres-vector.sql. Existing rows still use refreshVectors.
-- Tacit's packed MiniLM format is 384 little-endian IEEE 754 float32s.
CREATE FUNCTION tacit_full.decode_minilm(blob bytea, legacy text)
RETURNS public.vector LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  vals real[] := array_fill(0::real,ARRAY[384]);
  bits integer;
  exponent integer;
  fraction integer;
  magnitude double precision;
  peak double precision := 0;
  parsed jsonb;
BEGIN
  IF blob IS NOT NULL THEN
    IF octet_length(blob) <> 1536 THEN RETURN NULL; END IF;
    FOR i IN 0..383 LOOP
      bits := get_byte(blob,i*4) | (get_byte(blob,i*4+1)<<8)
        | (get_byte(blob,i*4+2)<<16) | (get_byte(blob,i*4+3)<<24);
      exponent := (bits>>23) & 255;
      fraction := bits & 8388607;
      IF exponent=255 THEN RETURN NULL; END IF;
      IF exponent=0 THEN
        magnitude := fraction * power(2::double precision,-149);
      ELSE
        magnitude := (8388608+fraction) * power(2::double precision,exponent-150);
      END IF;
      peak := greatest(peak,magnitude);
      vals[i+1] := CASE WHEN bits<0 THEN -magnitude ELSE magnitude END;
    END LOOP;
  ELSIF legacy IS NOT NULL THEN
    parsed := legacy::jsonb;
    IF jsonb_typeof(parsed)<>'array' THEN RETURN NULL; END IF;
    IF jsonb_array_length(parsed)<>384 OR EXISTS (
      SELECT FROM jsonb_array_elements(parsed) x WHERE jsonb_typeof(x)<>'number'
    ) THEN RETURN NULL; END IF;
    SELECT array_agg(value::real ORDER BY ord),max(abs(value::double precision))
      INTO vals,peak FROM jsonb_array_elements_text(parsed) WITH ORDINALITY AS t(value,ord);
  END IF;
  IF peak<1e-10 OR peak>1e10 THEN RETURN NULL; END IF;
  RETURN vals::public.vector;
EXCEPTION WHEN data_exception THEN
  -- Malformed legacy rows remain eligible for the compatibility search.
  RETURN NULL;
END;
$$;

CREATE FUNCTION tacit_full.sync_vector() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v public.vector;
BEGIN
  IF NEW.quarantined_at IS NULL AND NEW.source_deleted_at IS NULL AND NEW.superseded_at IS NULL THEN
    v := tacit_full.decode_minilm(NEW.embedding_blob,NEW.embedding_text);
  END IF;
  IF v IS NULL THEN
    DELETE FROM tacit_full.document_vectors WHERE document_id=NEW.id AND project_id=NEW.project_id;
  ELSE
    INSERT INTO tacit_full.document_vectors(project_id,document_id,embedding)
      VALUES(NEW.project_id,NEW.id,v)
      ON CONFLICT(document_id) DO UPDATE SET embedding=EXCLUDED.embedding;
  END IF;
  RETURN NEW;
END;
$$;

-- Keep the original BEFORE trigger for changes to the composite foreign key.
DROP TRIGGER invalidate_vector ON tacit_full.documents;
CREATE TRIGGER invalidate_vector BEFORE UPDATE OF project_id,id ON tacit_full.documents
FOR EACH ROW EXECUTE FUNCTION tacit_full.invalidate_vector();
CREATE TRIGGER sync_vector AFTER INSERT OR UPDATE OF embedding_blob,embedding_text,project_id,id,
  quarantined_at,superseded_at,source_deleted_at ON tacit_full.documents
FOR EACH ROW EXECUTE FUNCTION tacit_full.sync_vector();
