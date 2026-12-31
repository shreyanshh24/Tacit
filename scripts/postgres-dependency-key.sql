-- For older tacit_full snapshots only. One atomic statement, no row rewrites.
DO $upgrade$
DECLARE
  key_columns text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO key_columns
    FROM pg_constraint
    WHERE conrelid='tacit_full.assumption_dependencies'::regclass
      AND conname='assumption_dependencies_pkey' AND contype='p';
  IF key_columns = 'PRIMARY KEY (project_id, assumption_id, decision_id)' THEN
    ALTER TABLE tacit_full.assumption_dependencies
      DROP CONSTRAINT assumption_dependencies_pkey,
      ADD PRIMARY KEY(project_id, assumption_id, decision_id, ticket);
  ELSIF key_columns IS DISTINCT FROM 'PRIMARY KEY (project_id, assumption_id, decision_id, ticket)' THEN
    RAISE EXCEPTION 'Unexpected dependency key, no changes applied';
  END IF;
END
$upgrade$;
