-- 0058: row-level security that works for the documented (non-superuser) owner
-- role, merchant backups, one barcode normalization, a single default price
-- list, and index/foreign-key clean-up. Safe to replay.

-- The owner role is subject to FORCE ROW LEVEL SECURITY, so this function's own
-- read of user_memberships re-enters the policy that calls it. The local guard
-- answers false for the nested call; the caller's own membership row stays
-- visible through the identity clause of the policy.
CREATE OR REPLACE FUNCTION app_can_manage_memberships(p_merchant_id UUID) RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_catalog AS $$
DECLARE
    allowed BOOLEAN;
BEGIN
    IF COALESCE(current_setting('app.membership_probe', true), '') = 'on' THEN
        RETURN false;
    END IF;
    IF app_is_platform_admin() THEN
        RETURN true;
    END IF;
    PERFORM set_config('app.membership_probe', 'on', true);
    SELECT EXISTS (
        SELECT 1
          FROM user_memberships um
          JOIN membership_roles mr
            ON mr.merchant_id = um.merchant_id AND mr.membership_id = um.id
          JOIN roles r
            ON r.merchant_id = mr.merchant_id AND r.id = mr.role_id
          LEFT JOIN role_permissions rp ON rp.role_id = r.id
         WHERE um.merchant_id = p_merchant_id
           AND um.identity_id = app_current_user_id()
           AND um.is_active
           AND (mr.valid_until IS NULL OR mr.valid_until >= now())
           AND (rp.permission_code = 'membership.manage' OR r.code IN ('admin', 'merchant'))
    ) INTO allowed;
    PERFORM set_config('app.membership_probe', '', true);
    RETURN allowed;
END;
$$;

-- The policies call these checks in every statement. PostgreSQL plans a SQL
-- function again on each call, about 20 ms for a permission check because the
-- tables it reads are protected too. PL/pgSQL keeps the plan for the session.
-- The conditions themselves are unchanged.
CREATE OR REPLACE FUNCTION app_is_platform_admin() RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_catalog AS $$
BEGIN
    RETURN EXISTS (
        SELECT 1
          FROM pg_roles r
         WHERE r.rolname = 'platform_admin'
           AND pg_has_role(session_user, r.oid, 'member')
    ) OR EXISTS (
        SELECT 1 FROM public.platform_admin_identities pai
         WHERE pai.identity_id = public.app_current_user_id()
    );
END;
$$;
CREATE OR REPLACE FUNCTION app_is_authenticated_member(p_merchant_id uuid) RETURNS BOOLEAN
LANGUAGE plpgsql STABLE AS $$
BEGIN
    RETURN EXISTS (
        SELECT 1
          FROM user_memberships um
         WHERE um.merchant_id = p_merchant_id
           AND um.identity_id = app_current_user_id()
           AND um.is_active
    );
END;
$$;
CREATE OR REPLACE FUNCTION app_has_permission(p_permission_code character varying) RETURNS BOOLEAN
LANGUAGE plpgsql STABLE AS $$
BEGIN
    RETURN app_is_platform_admin()
        OR EXISTS (
            SELECT 1
              FROM user_memberships um
              JOIN membership_roles mr
                ON mr.merchant_id = um.merchant_id
               AND mr.membership_id = um.id
              JOIN roles r
                ON r.merchant_id = mr.merchant_id
               AND r.id = mr.role_id
              LEFT JOIN role_permissions rp
                ON rp.role_id = r.id
             WHERE um.merchant_id = app_current_merchant_id()
               AND um.identity_id = app_current_user_id()
               AND um.is_active
               AND (mr.valid_until IS NULL OR mr.valid_until >= now())
               AND (
                   rp.permission_code = p_permission_code
                   OR (p_permission_code IN ('tenant.read','tenant.write','rbac.manage','membership.manage','stock_in','orders.refund','reports.read') AND r.code IN ('admin','merchant'))
               )
        );
END;
$$;
CREATE OR REPLACE FUNCTION app_can_read_tenant(p_merchant_id uuid) RETURNS BOOLEAN
LANGUAGE plpgsql STABLE AS $$
BEGIN
    RETURN app_is_platform_admin() OR app_is_telegram_service()
        OR (p_merchant_id = app_current_merchant_id() AND app_is_authenticated_member(p_merchant_id)
            AND (app_has_permission('tenant.read') OR app_has_permission('tenant.write')));
END;
$$;
CREATE OR REPLACE FUNCTION app_can_write_tenant(p_merchant_id uuid) RETURNS BOOLEAN
LANGUAGE plpgsql STABLE AS $$
BEGIN
    RETURN app_is_platform_admin() OR app_is_telegram_service()
        OR (p_merchant_id = app_current_merchant_id() AND app_is_authenticated_member(p_merchant_id)
            AND app_has_permission('tenant.write'));
END;
$$;
-- Cross-tenant services that every tenant policy already admitted.
CREATE OR REPLACE FUNCTION app_is_trusted_service() RETURNS BOOLEAN LANGUAGE plpgsql STABLE AS $$
BEGIN
    RETURN app_is_platform_admin() OR app_is_telegram_service();
END;
$$;

DROP POLICY IF EXISTS tenant_select ON user_memberships;
CREATE POLICY tenant_select ON user_memberships FOR SELECT
    USING (
        (SELECT app_is_platform_admin())
        OR (merchant_id = (SELECT app_current_merchant_id()) AND identity_id = (SELECT app_current_user_id()) AND is_active)
        -- Login and token refresh must find the caller's own memberships before
        -- a merchant has been chosen.
        OR (identity_id = (SELECT app_current_user_id()) AND current_setting('app.auth_mode', true) IN ('login', 'refresh'))
        OR (merchant_id = (SELECT app_current_merchant_id()) AND (SELECT app_can_manage_memberships(app_current_merchant_id())))
    );

-- Login and refresh join merchants before the tenant context exists.
DROP POLICY IF EXISTS merchant_read_access ON merchants;
CREATE POLICY merchant_read_access ON merchants FOR SELECT
    USING (
        app_can_read_tenant(id)
        OR (current_setting('app.auth_mode', true) IN ('login', 'refresh')
            AND EXISTS (SELECT 1 FROM user_memberships um WHERE um.merchant_id = merchants.id AND um.identity_id = app_current_user_id()))
    );

-- Tables that carry merchant data but had no forced tenant policy.
DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['ai_conversations','ai_messages','deliveries','repair_drafts','repair_order_images','repair_payment_allocations','shop_modules'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_access ON %I', t);
        EXECUTE format('CREATE POLICY tenant_access ON %I USING (app_can_read_tenant(merchant_id)) WITH CHECK (app_can_write_tenant(merchant_id))', t);
    END LOOP;
    -- Chat is available to members who may only read business data.
    FOREACH t IN ARRAY ARRAY['ai_conversations','ai_messages'] LOOP
        EXECUTE format('DROP POLICY tenant_access ON %I', t);
        EXECUTE format('CREATE POLICY tenant_access ON %I USING (app_can_read_tenant(merchant_id)) WITH CHECK (app_can_read_tenant(merchant_id))', t);
    END LOOP;
    FOREACH t IN ARRAY ARRAY['ai_chat_deletion_logs','receptionist_bookings','receptionist_conversations','receptionist_daily_usage','receptionist_messages','receptionist_oauth_states','receptionist_settings'] LOOP
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    END LOOP;
END $$;
DROP POLICY IF EXISTS repair_drafts_tenant_isolation ON repair_drafts;

CREATE TABLE IF NOT EXISTS merchant_backups (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    merchant_id UUID NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
    device_id VARCHAR(255) NOT NULL,
    file_path TEXT NOT NULL,
    file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0),
    sha256_checksum CHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_merchant_backups_latest ON merchant_backups(merchant_id, created_at DESC);
ALTER TABLE merchant_backups ENABLE ROW LEVEL SECURITY;
ALTER TABLE merchant_backups FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_access ON merchant_backups;
CREATE POLICY tenant_access ON merchant_backups USING (app_can_read_tenant(merchant_id)) WITH CHECK (app_can_write_tenant(merchant_id));

-- The generic policies called a membership function for every row. As scalar
-- subqueries they run once per statement and let merchant_id use its indexes.
DO $$
DECLARE
    p RECORD;
    readable CONSTANT TEXT := '((SELECT app_is_trusted_service()) OR (merchant_id = (SELECT app_current_merchant_id()) AND (SELECT app_can_read_tenant(app_current_merchant_id()))))';
    writable CONSTANT TEXT := '((SELECT app_is_trusted_service()) OR (merchant_id = (SELECT app_current_merchant_id()) AND (SELECT app_can_write_tenant(app_current_merchant_id()))))';
BEGIN
    FOR p IN SELECT tablename, policyname, qual, with_check FROM pg_policies WHERE schemaname = 'public'
              AND (qual IN ('app_can_read_tenant(merchant_id)', 'app_can_write_tenant(merchant_id)')
                   OR with_check IN ('app_can_read_tenant(merchant_id)', 'app_can_write_tenant(merchant_id)')) LOOP
        IF p.qual = 'app_can_read_tenant(merchant_id)' THEN
            EXECUTE format('ALTER POLICY %I ON %I USING %s', p.policyname, p.tablename, readable);
        ELSIF p.qual = 'app_can_write_tenant(merchant_id)' THEN
            EXECUTE format('ALTER POLICY %I ON %I USING %s', p.policyname, p.tablename, writable);
        END IF;
        IF p.with_check = 'app_can_read_tenant(merchant_id)' THEN
            EXECUTE format('ALTER POLICY %I ON %I WITH CHECK %s', p.policyname, p.tablename, readable);
        ELSIF p.with_check = 'app_can_write_tenant(merchant_id)' THEN
            EXECUTE format('ALTER POLICY %I ON %I WITH CHECK %s', p.policyname, p.tablename, writable);
        END IF;
    END LOOP;
END $$;

-- One normalization rule for every barcode writer and reader. Codes that would
-- collide keep their old value and stay visible to the merchant for clean-up.
CREATE OR REPLACE FUNCTION normalize_barcode_registry_code() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    NEW.normalized_code := lower(btrim(NEW.code));
    RETURN NEW;
END;
$$;
UPDATE barcode_registry b SET normalized_code = lower(btrim(b.code))
 WHERE b.normalized_code <> lower(btrim(b.code))
   AND NOT EXISTS (SELECT 1 FROM barcode_registry o WHERE o.merchant_id = b.merchant_id AND o.id <> b.id AND lower(btrim(o.code)) = lower(btrim(b.code)));
DROP TRIGGER IF EXISTS trg_normalize_barcode_registry_code ON barcode_registry;
CREATE TRIGGER trg_normalize_barcode_registry_code BEFORE INSERT OR UPDATE OF code, normalized_code ON barcode_registry
    FOR EACH ROW EXECUTE FUNCTION normalize_barcode_registry_code();

-- Exactly one default price list per merchant. RETAIL wins when several exist.
UPDATE price_lists p SET is_default = false
 WHERE p.is_default AND p.id <> (
    SELECT k.id FROM price_lists k WHERE k.merchant_id = p.merchant_id AND k.is_default
     ORDER BY (upper(k.code) = 'RETAIL') DESC, k.code, k.id LIMIT 1);
-- POS prices come from the default list, so every merchant with lists needs one.
UPDATE price_lists p SET is_default = true
 WHERE NOT EXISTS (SELECT 1 FROM price_lists d WHERE d.merchant_id = p.merchant_id AND d.is_default)
   AND p.id = (SELECT k.id FROM price_lists k WHERE k.merchant_id = p.merchant_id
                ORDER BY (upper(k.code) = 'RETAIL') DESC, k.code, k.id LIMIT 1);
CREATE OR REPLACE FUNCTION keep_single_default_price_list() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.is_default THEN
        UPDATE price_lists SET is_default = false
         WHERE merchant_id = NEW.merchant_id AND id <> NEW.id AND is_default;
    ELSIF TG_OP = 'INSERT' THEN
        NEW.is_default := NOT EXISTS (SELECT 1 FROM price_lists WHERE merchant_id = NEW.merchant_id AND is_default);
    ELSIF OLD.is_default AND pg_trigger_depth() = 1 THEN
        RAISE EXCEPTION 'Choose another default price list instead of removing the current one.';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_single_default_price_list ON price_lists;
CREATE TRIGGER trg_single_default_price_list BEFORE INSERT OR UPDATE OF is_default ON price_lists
    FOR EACH ROW EXECUTE FUNCTION keep_single_default_price_list();
CREATE UNIQUE INDEX IF NOT EXISTS uq_price_lists_default ON price_lists(merchant_id) WHERE is_default;

-- Repairs whose total rose after payment.
UPDATE repair_orders SET payment_status = 'DEPOSIT_PAID'
 WHERE payment_status = 'PAID' AND deposit_paid > 0 AND deposit_paid < total_cost;

INSERT INTO permissions(code, description) VALUES
    ('orders.refund', 'Refund captured payments'),
    ('reports.read', 'View sales, cost and profit reports')
ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permissions(role_id, permission_code)
SELECT r.id, p.code FROM roles r CROSS JOIN (VALUES ('orders.refund'), ('reports.read')) p(code)
 WHERE r.code IN ('merchant', 'owner')
ON CONFLICT (role_id, permission_code) DO NOTHING;

CREATE INDEX IF NOT EXISTS idx_product_variants_product ON product_variants(merchant_id, product_id);
CREATE INDEX IF NOT EXISTS idx_product_prices_variant ON product_prices(merchant_id, variant_id);
CREATE INDEX IF NOT EXISTS idx_orders_location_time ON orders(merchant_id, fulfillment_location_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_time ON orders(merchant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(merchant_id, customer_id);
CREATE INDEX IF NOT EXISTS idx_order_lines_variant ON order_lines(merchant_id, variant_id);
CREATE INDEX IF NOT EXISTS idx_inventory_movements_source ON inventory_movements(merchant_id, source_location_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_inventory_movements_destination ON inventory_movements(merchant_id, destination_location_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_inventory_movements_order_line ON inventory_movements(merchant_id, order_line_id) WHERE order_line_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inventory_movements_receipt_line ON inventory_movements(merchant_id, receipt_line_id) WHERE receipt_line_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inventory_balances_variant ON inventory_balances(merchant_id, variant_id);
CREATE INDEX IF NOT EXISTS idx_inventory_reservations_order_line ON inventory_reservations(merchant_id, order_line_id);
CREATE INDEX IF NOT EXISTS idx_inventory_reservations_variant ON inventory_reservations(merchant_id, variant_id);
CREATE INDEX IF NOT EXISTS idx_inventory_cost_allocations_layer ON inventory_cost_allocations(merchant_id, cost_layer_id);
CREATE INDEX IF NOT EXISTS idx_repair_orders_customer ON repair_orders(merchant_id, customer_id);
CREATE INDEX IF NOT EXISTS idx_repair_orders_service ON repair_orders(merchant_id, service_id);
CREATE INDEX IF NOT EXISTS idx_service_orders_shop ON service_orders(merchant_id, shop_id, opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(merchant_id, phone) WHERE phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_telegram_order_sources_shop ON telegram_order_sources(merchant_id, shop_id);
CREATE INDEX IF NOT EXISTS idx_idempotency_keys_expiry ON idempotency_keys(expires_at);

-- Change numbers are handed out when a transaction starts writing, so a slower
-- transaction could publish a lower number after a device had already read past
-- it, and the device would never receive that change. Numbering again at commit,
-- one merchant transaction at a time, makes numbers appear in reading order.
CREATE OR REPLACE FUNCTION publish_sync_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('sync-changes:' || NEW.merchant_id::text, 0));
    UPDATE sync_changes SET server_sequence = nextval('sync_server_sequence_seq')
     WHERE merchant_id = NEW.merchant_id AND id = NEW.id;
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS trg_sync_change_publish ON sync_changes;
CREATE CONSTRAINT TRIGGER trg_sync_change_publish AFTER INSERT ON sync_changes
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION publish_sync_change();

-- One person used to get a new customer record at every visit. Records of one
-- merchant with the same phone number and the same name become one record: the
-- oldest. A record that cannot be merged safely stays as it is.
DO $$
DECLARE dup RECORD; fk RECORD;
BEGIN
    FOR dup IN
        SELECT merchant_id, id, keeper FROM (
            SELECT merchant_id, id, first_value(id) OVER (PARTITION BY merchant_id, regexp_replace(phone, '[^0-9]', '', 'g'), lower(btrim(display_name)) ORDER BY created_at, id) AS keeper
              FROM customers WHERE regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') <> '') x
         WHERE id <> keeper
    LOOP
        BEGIN
            FOR fk IN
                SELECT DISTINCT c.conrelid::regclass AS tbl, a.attname AS col
                  FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
                 WHERE c.contype = 'f' AND c.confrelid = 'customers'::regclass AND a.attname <> 'merchant_id'
            LOOP
                EXECUTE format('UPDATE %s SET %I = $1 WHERE merchant_id = $2 AND %I = $3', fk.tbl, fk.col, fk.col) USING dup.keeper, dup.merchant_id, dup.id;
            END LOOP;
            DELETE FROM customers WHERE merchant_id = dup.merchant_id AND id = dup.id;
        EXCEPTION WHEN OTHERS THEN
            RAISE NOTICE 'customer % was not merged: %', dup.id, SQLERRM;
        END;
    END LOOP;
END $$;
CREATE INDEX IF NOT EXISTS idx_customers_phone_digits ON customers(merchant_id, (regexp_replace(phone, '[^0-9]', '', 'g')));
CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(merchant_id, lower(btrim(display_name)));

-- Exact copies of a unique or primary-key index.
DROP INDEX IF EXISTS idx_variant_identifier_rules_variant, idx_inventory_asset_identifiers_lookup, idx_bank_reconciliation_items_reconciliation,
    idx_payment_settings_shop, idx_ecommerce_store_variants_product, idx_customer_tags_merchant, idx_customer_tag_map_customer,
    idx_email_templates_code, idx_document_sequences_type, idx_workflow_rules_workflow_sequence, idx_patient_identifiers_lookup,
    idx_service_order_work_items_order, idx_service_order_attachments_order, idx_repair_work_item_devices_device,
    idx_repair_device_identifiers_lookup, idx_clinical_notes_encounter_version, idx_treatment_plan_items_plan;

-- Foreign keys declared twice with the same columns and delete action.
DO $$
DECLARE d RECORD;
BEGIN
    FOR d IN
        SELECT conrelid::regclass AS tbl, conname FROM (
            SELECT conrelid, conname, row_number() OVER (PARTITION BY conrelid, conkey, confrelid, confkey, confdeltype, confupdtype, condeferrable ORDER BY (conname LIKE '%\_fkey') DESC, conname) AS n
              FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace) x
         WHERE n > 1
    LOOP
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', d.tbl, d.conname);
    END LOOP;
END $$;
