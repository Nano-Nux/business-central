-- NUMERIC accepts 'NaN' and 'Infinity', and one such price or quantity spreads
-- into every total that adds it up. Refuse them in every numeric column.
-- NOT VALID checks new and changed rows only, so this never fails on old data.
-- NaN sorts above Infinity, so the upper bound rejects it too.
-- Safe to run more than once.
DO $$
DECLARE
    item RECORD;
BEGIN
    FOR item IN
        SELECT c.oid::regclass AS table_name, a.attname AS column_name,
               left(c.relname || '_' || a.attname, 50) || '_finite' AS constraint_name
          FROM pg_attribute a
          JOIN pg_class c ON c.oid = a.attrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = current_schema()
           AND c.relkind IN ('r', 'p') AND NOT c.relispartition
           AND a.attnum > 0 AND NOT a.attisdropped
           AND a.atttypid = 'numeric'::regtype
    LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = item.table_name AND conname = item.constraint_name) THEN
            EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%I > ''-Infinity''::numeric AND %I < ''Infinity''::numeric) NOT VALID',
                item.table_name, item.constraint_name, item.column_name, item.column_name);
        END IF;
    END LOOP;
END $$;
