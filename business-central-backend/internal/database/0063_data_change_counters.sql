-- 0063: change numbers that tell a device which lists to read again. Triggers
-- count every write, so no writer can be missed. Additive and safe to replay.
--
-- Each database connection counts in its own row (writer = backend process id),
-- so concurrent sales never wait for each other here. The value of a data set is
-- the sum of its rows.
CREATE TABLE IF NOT EXISTS data_change_counters (
    merchant_id UUID NOT NULL,
    data_set    TEXT NOT NULL,
    -- The shop the change belongs to; all zero when every shop may see it.
    scope_id    UUID NOT NULL,
    writer      INTEGER NOT NULL,
    changes     BIGINT NOT NULL DEFAULT 1,
    PRIMARY KEY (merchant_id, data_set, scope_id, writer)
);

-- Triggers write as the table owner; other roles only read their own merchant.
ALTER TABLE data_change_counters ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS data_change_counters_tenant ON data_change_counters;
CREATE POLICY data_change_counters_tenant ON data_change_counters
    USING (merchant_id = NULLIF(current_setting('app.merchant_id', true), '')::uuid);

-- Arguments: how the shop is found, then the data sets the table belongs to.
CREATE OR REPLACE FUNCTION count_data_change() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog AS $$
DECLARE
    nobody CONSTANT UUID := '00000000-0000-0000-0000-000000000000';
    merchants UUID[];
    scopes UUID[];
BEGIN
    IF TG_ARGV[0] = 'shop' THEN
        SELECT array_agg(c.merchant_id), array_agg(c.scope) INTO merchants, scopes
          FROM (SELECT DISTINCT merchant_id, shop_id AS scope FROM changed) c;
    ELSIF TG_ARGV[0] = 'owner' THEN
        SELECT array_agg(c.merchant_id), array_agg(c.scope) INTO merchants, scopes
          FROM (SELECT DISTINCT merchant_id, owner_shop_id AS scope FROM changed) c;
    ELSIF TG_ARGV[0] = 'location' THEN
        SELECT array_agg(c.merchant_id), array_agg(c.scope) INTO merchants, scopes
          FROM (SELECT DISTINCT x.merchant_id, l.shop_id AS scope FROM changed x
                  LEFT JOIN locations l ON l.merchant_id = x.merchant_id AND l.id = x.location_id) c;
    ELSIF TG_ARGV[0] = 'movement' THEN
        SELECT array_agg(c.merchant_id), array_agg(c.scope) INTO merchants, scopes
          FROM (SELECT DISTINCT x.merchant_id, l.shop_id AS scope FROM changed x
                  LEFT JOIN locations l ON l.merchant_id = x.merchant_id
                   AND l.id IN (x.source_location_id, x.destination_location_id)) c;
    ELSIF TG_ARGV[0] = 'sale' THEN
        SELECT array_agg(c.merchant_id), array_agg(c.scope) INTO merchants, scopes
          FROM (SELECT DISTINCT x.merchant_id, l.shop_id AS scope FROM changed x
                  LEFT JOIN locations l ON l.merchant_id = x.merchant_id AND l.id = x.fulfillment_location_id) c;
    ELSE
        SELECT array_agg(c.merchant_id), array_agg(c.scope) INTO merchants, scopes
          FROM (SELECT DISTINCT merchant_id, NULL::uuid AS scope FROM changed) c;
    END IF;
    IF merchants IS NULL THEN
        RETURN NULL;
    END IF;
    INSERT INTO data_change_counters AS counters (merchant_id, data_set, scope_id, writer)
    SELECT DISTINCT found.merchant_id, TG_ARGV[n], COALESCE(found.scope, nobody), pg_backend_pid()
      FROM unnest(merchants, scopes) AS found(merchant_id, scope), generate_series(1, TG_NARGS - 1) AS n
     ORDER BY 1, 2, 3
    ON CONFLICT (merchant_id, data_set, scope_id, writer) DO UPDATE SET changes = counters.changes + 1;
    RETURN NULL;
END;
$$;

DO $$
DECLARE
    item RECORD;
    event TEXT;
    arguments TEXT;
BEGIN
    FOR item IN SELECT * FROM (VALUES
        ('products', 'owner,catalog'),
        ('product_variants', 'owner,catalog'),
        ('barcode_registry', 'owner,catalog'),
        ('catalog_product_images', 'merchant,catalog'),
        ('catalog_variant_images', 'merchant,catalog'),
        ('catalog_product_categories', 'merchant,catalog'),
        ('catalog_attribute_values', 'merchant,catalog'),
        ('variant_inventory_policies', 'merchant,catalog'),
        ('product_variant_units', 'merchant,catalog'),
        ('product_prices', 'merchant,catalog,lists'),
        ('price_lists', 'merchant,catalog,lists'),
        ('catalog_brands', 'merchant,catalog,lists'),
        ('catalog_categories', 'merchant,catalog,lists'),
        ('unit_definitions', 'merchant,catalog,lists'),
        ('inventory_balances', 'location,stock'),
        ('inventory_assets', 'location,stock'),
        ('inventory_cost_layers', 'location,stock'),
        ('inventory_movements', 'movement,history'),
        ('inventory_transformations', 'location,history'),
        ('locations', 'shop,lists,stock'),
        ('unit_conversions', 'merchant,lists'),
        ('catalog_attribute_definitions', 'merchant,lists'),
        ('catalog_attribute_options', 'merchant,lists'),
        ('promotions', 'merchant,lists'),
        ('promotion_codes', 'merchant,lists'),
        ('promotion_products', 'merchant,lists'),
        ('payment_types', 'merchant,lists'),
        ('deliveries', 'shop,lists'),
        ('repair_presets', 'shop,lists'),
        ('custom_field_definitions', 'merchant,lists'),
        ('service_catalog', 'merchant,lists'),
        ('service_categories', 'merchant,lists'),
        ('service_prices', 'merchant,lists'),
        ('shops', 'merchant,lists'),
        ('roles', 'merchant,lists'),
        ('user_memberships', 'merchant,lists'),
        ('membership_roles', 'merchant,lists'),
        ('stock_conversion_rules', 'merchant,lists'),
        ('payment_settings', 'shop,lists'),
        ('merchant_settings', 'merchant,lists'),
        ('merchant_custom_themes', 'merchant,lists'),
        ('merchant_modules', 'merchant,lists'),
        ('shop_modules', 'shop,lists'),
        ('tax_rates', 'merchant,lists'),
        ('customers', 'merchant,customers'),
        ('customer_addresses', 'merchant,customers'),
        ('customer_notes', 'merchant,customers'),
        ('orders', 'sale,sales,customers'),
        ('order_lines', 'merchant,sales'),
        ('payments', 'merchant,sales,repairs'),
        ('refunds', 'merchant,sales,repairs'),
        ('order_promotions', 'merchant,sales'),
        ('service_orders', 'shop,repairs,sales'),
        ('repair_orders', 'merchant,repairs'),
        ('repair_drafts', 'shop,repairs'),
        ('service_order_work_items', 'merchant,repairs'),
        ('service_order_items', 'merchant,repairs'),
        ('service_order_notes', 'merchant,repairs'),
        ('repair_devices', 'merchant,repairs'),
        ('repair_work_item_devices', 'merchant,repairs'),
        ('repair_diagnostics', 'merchant,repairs'),
        ('repair_order_images', 'merchant,repairs'),
        ('repair_order_parts', 'merchant,repairs'),
        ('repair_approvals', 'merchant,repairs'),
        ('repair_warranties', 'merchant,repairs'),
        ('repair_payment_allocations', 'merchant,repairs'),
        ('service_work_item_payment_allocations', 'merchant,repairs'),
        ('custom_field_values', 'merchant,repairs')
    ) AS watched(table_name, spec) LOOP
        CONTINUE WHEN to_regclass('public.' || item.table_name) IS NULL;
        arguments := (SELECT string_agg(quote_literal(part), ',' ORDER BY position)
                        FROM unnest(string_to_array(item.spec, ',')) WITH ORDINALITY AS parts(part, position));
        FOREACH event IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE'] LOOP
            EXECUTE format('DROP TRIGGER IF EXISTS count_%s ON %I', lower(event), item.table_name);
            EXECUTE format('CREATE TRIGGER count_%s AFTER %s ON %I REFERENCING %s TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION count_data_change(%s)',
                lower(event), event, item.table_name, CASE event WHEN 'DELETE' THEN 'OLD' ELSE 'NEW' END, arguments);
        END LOOP;
    END LOOP;
END;
$$;
