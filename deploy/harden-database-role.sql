-- Gives the backend its own database user without administrator rights.
--
-- PostgreSQL ignores every tenant isolation rule for a superuser or a role with
-- BYPASSRLS. Run this once, as the current administrator role, in the backend's
-- database, while the backend is stopped and after making a backup:
--
--   psql "$ADMIN_DATABASE_URL" -v ON_ERROR_STOP=1 -v app_password='<new password>' -f harden-database-role.sql
--
-- Then put the user business_central_app and the new password in the backend's
-- DATABASE_URL and start the backend. Changing DATABASE_URL back undoes it.
\set ON_ERROR_STOP on
\if :{?app_password}
\else
  \warn 'Pass the new password with -v app_password=...'
  \quit
\endif

BEGIN;
SELECT format('CREATE ROLE business_central_app LOGIN PASSWORD %L NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION', :'app_password')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'business_central_app') \gexec
SELECT format('ALTER ROLE business_central_app LOGIN PASSWORD %L NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION', :'app_password') \gexec

-- The backend applies its own migrations, so it must own the database objects.
-- Objects that belong to an extension stay with the administrator.
DO $$
DECLARE item RECORD;
BEGIN
    EXECUTE format('ALTER DATABASE %I OWNER TO business_central_app', current_database());
    ALTER SCHEMA public OWNER TO business_central_app;
    FOR item IN
        SELECT c.oid::regclass AS name, c.relkind FROM pg_class c
         WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p','v','m','S','f')
           AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('e','a','i') AND (d.deptype = 'e' OR c.relkind = 'S'))
    LOOP
        EXECUTE format('ALTER %s %s OWNER TO business_central_app', CASE item.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'S' THEN 'SEQUENCE' WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'TABLE' END, item.name);
    END LOOP;
    FOR item IN
        SELECT p.oid::regprocedure AS name FROM pg_proc p
         WHERE p.pronamespace = 'public'::regnamespace
           AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
    LOOP
        EXECUTE format('ALTER ROUTINE %s OWNER TO business_central_app', item.name);
    END LOOP;
    FOR item IN
        SELECT t.oid::regtype AS name FROM pg_type t
         WHERE t.typnamespace = 'public'::regnamespace AND t.typtype IN ('e','d')
           AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
    LOOP
        EXECUTE format('ALTER TYPE %s OWNER TO business_central_app', item.name);
    END LOOP;
END $$;
COMMIT;

SELECT rolname, rolsuper AS superuser, rolbypassrls AS ignores_tenant_rules,
       (SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tableowner <> 'business_central_app') AS tables_not_moved
  FROM pg_roles WHERE rolname = 'business_central_app';
