-- 0060: a shop either uses the merchant's shared product list, or only its own
-- products. products.owner_shop_id is NULL for shared products and names the
-- only shop that lists the product otherwise. Safe to run more than once.
ALTER TABLE shops ADD COLUMN IF NOT EXISTS share_merchant_products BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS owner_shop_id UUID;
ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS owner_shop_id UUID;
ALTER TABLE barcode_registry ADD COLUMN IF NOT EXISTS owner_shop_id UUID;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_owner_shop_fkey' AND conrelid = 'products'::regclass) THEN
        ALTER TABLE products ADD CONSTRAINT products_owner_shop_fkey
            FOREIGN KEY (merchant_id, owner_shop_id) REFERENCES shops(merchant_id, id);
    END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_products_owner_shop ON products(merchant_id, owner_shop_id) WHERE owner_shop_id IS NOT NULL;

-- The product list of a shop: the all-zero id is the merchant's shared list, a
-- shop id is that shop's own list, and NULL (no shop given) is every list.
CREATE OR REPLACE FUNCTION shop_product_list(p_merchant_id UUID, p_shop_id UUID)
RETURNS UUID LANGUAGE sql STABLE AS $$
    SELECT CASE WHEN p_shop_id IS NULL
                  OR EXISTS (SELECT 1 FROM shops s WHERE s.merchant_id = p_merchant_id AND s.id = p_shop_id AND NOT s.share_merchant_products)
                THEN p_shop_id ELSE '00000000-0000-0000-0000-000000000000'::uuid END;
$$;
-- The one rule every reader uses. Long lists look the shop's list up once and
-- pass it here, which PostgreSQL turns into a plain comparison per product.
CREATE OR REPLACE FUNCTION product_in_list(p_owner_shop_id UUID, p_list UUID)
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE AS $$
    SELECT p_list IS NULL OR COALESCE(p_owner_shop_id, '00000000-0000-0000-0000-000000000000'::uuid) = p_list;
$$;
CREATE OR REPLACE FUNCTION shop_lists_product(p_merchant_id UUID, p_shop_id UUID, p_owner_shop_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
    SELECT product_in_list(p_owner_shop_id, shop_product_list(p_merchant_id, p_shop_id));
$$;

-- A product stays in the list it was created in; stock and sales refer to it.
CREATE OR REPLACE FUNCTION keep_product_owner_shop() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.owner_shop_id IS DISTINCT FROM OLD.owner_shop_id THEN
        RAISE EXCEPTION 'A product cannot be moved to another product list.';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_product_owner_shop_keep ON products;
CREATE TRIGGER trg_product_owner_shop_keep BEFORE UPDATE OF owner_shop_id ON products
    FOR EACH ROW EXECUTE FUNCTION keep_product_owner_shop();

-- Variants and barcodes carry a copy, because codes are unique per product list.
CREATE OR REPLACE FUNCTION copy_product_owner_shop() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME = 'product_variants' THEN
        SELECT p.owner_shop_id INTO NEW.owner_shop_id FROM products p
         WHERE p.merchant_id = NEW.merchant_id AND p.id = NEW.product_id;
    ELSIF NEW.product_id IS NOT NULL THEN
        SELECT p.owner_shop_id INTO NEW.owner_shop_id FROM products p
         WHERE p.merchant_id = NEW.merchant_id AND p.id = NEW.product_id;
    ELSE
        SELECT v.owner_shop_id INTO NEW.owner_shop_id FROM product_variants v
         WHERE v.merchant_id = NEW.merchant_id AND v.id = COALESCE(NEW.variant_id,
            (SELECT a.variant_id FROM inventory_assets a WHERE a.merchant_id = NEW.merchant_id AND a.id = NEW.asset_id),
            (SELECT b.variant_id FROM inventory_batches b WHERE b.merchant_id = NEW.merchant_id AND b.id = NEW.batch_id));
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_product_variant_owner_shop ON product_variants;
CREATE TRIGGER trg_product_variant_owner_shop BEFORE INSERT OR UPDATE OF product_id, owner_shop_id ON product_variants
    FOR EACH ROW EXECUTE FUNCTION copy_product_owner_shop();
DROP TRIGGER IF EXISTS trg_barcode_registry_owner_shop ON barcode_registry;
CREATE TRIGGER trg_barcode_registry_owner_shop BEFORE INSERT OR UPDATE ON barcode_registry
    FOR EACH ROW EXECUTE FUNCTION copy_product_owner_shop();

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_variants_list_sku ON product_variants
    (merchant_id, COALESCE(owner_shop_id, '00000000-0000-0000-0000-000000000000'::uuid), sku);
CREATE UNIQUE INDEX IF NOT EXISTS uq_product_variants_list_barcode ON product_variants
    (merchant_id, COALESCE(owner_shop_id, '00000000-0000-0000-0000-000000000000'::uuid), barcode);
CREATE UNIQUE INDEX IF NOT EXISTS uq_barcode_registry_list_code ON barcode_registry
    (merchant_id, COALESCE(owner_shop_id, '00000000-0000-0000-0000-000000000000'::uuid), normalized_code);
ALTER TABLE product_variants DROP CONSTRAINT IF EXISTS product_variants_merchant_id_sku_key;
ALTER TABLE product_variants DROP CONSTRAINT IF EXISTS product_variants_merchant_id_barcode_key;
ALTER TABLE barcode_registry DROP CONSTRAINT IF EXISTS barcode_registry_merchant_id_normalized_code_key;
CREATE INDEX IF NOT EXISTS idx_product_variants_sku ON product_variants(merchant_id, sku);

-- New stock may only enter a shop that lists the product. Returns and reversals
-- undo something that already happened there, so they always pass. The advisory
-- lock makes stock arriving and the switch below wait for each other.
CREATE OR REPLACE FUNCTION require_listed_stock_product() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_shop UUID; product_owner UUID;
BEGIN
    IF NEW.destination_location_id IS NULL OR NEW.reverses_movement_id IS NOT NULL THEN
        RETURN NEW;
    END IF;
    SELECT l.shop_id INTO target_shop FROM locations l
     WHERE l.merchant_id = NEW.merchant_id AND l.id = NEW.destination_location_id;
    IF target_shop IS NULL THEN
        RETURN NEW;
    END IF;
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('shop-products:' || target_shop::text, 0));
    SELECT v.owner_shop_id INTO product_owner FROM product_variants v
     WHERE v.merchant_id = NEW.merchant_id AND v.id = NEW.variant_id;
    IF NOT shop_lists_product(NEW.merchant_id, target_shop, product_owner) THEN
        RAISE EXCEPTION 'This product is not in the product list of this shop.';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_inventory_movement_listed_product ON inventory_movements;
CREATE TRIGGER trg_inventory_movement_listed_product BEFORE INSERT ON inventory_movements
    FOR EACH ROW EXECUTE FUNCTION require_listed_stock_product();

-- A service ticket may only take products that its shop lists. Lines that are
-- already on a ticket stay as they are.
CREATE OR REPLACE FUNCTION require_listed_service_product() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ticket_shop UUID; product_owner UUID;
BEGIN
    IF NEW.variant_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.variant_id IS NOT DISTINCT FROM OLD.variant_id) THEN
        RETURN NEW;
    END IF;
    IF TG_TABLE_NAME = 'service_order_items' THEN
        SELECT so.shop_id INTO ticket_shop FROM service_orders so
         WHERE so.merchant_id = NEW.merchant_id AND so.id = NEW.service_order_id;
    ELSE
        SELECT so.shop_id INTO ticket_shop FROM repair_orders ro
          JOIN service_orders so ON so.merchant_id = ro.merchant_id AND so.id = ro.service_order_id
         WHERE ro.merchant_id = NEW.merchant_id AND ro.id = NEW.repair_order_id;
    END IF;
    SELECT v.owner_shop_id INTO product_owner FROM product_variants v
     WHERE v.merchant_id = NEW.merchant_id AND v.id = NEW.variant_id;
    IF NOT shop_lists_product(NEW.merchant_id, ticket_shop, product_owner) THEN
        RAISE EXCEPTION 'This product is not in the product list of this shop.';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_service_order_item_listed_product ON service_order_items;
CREATE TRIGGER trg_service_order_item_listed_product BEFORE INSERT OR UPDATE OF variant_id ON service_order_items
    FOR EACH ROW EXECUTE FUNCTION require_listed_service_product();
DROP TRIGGER IF EXISTS trg_repair_order_part_listed_product ON repair_order_parts;
CREATE TRIGGER trg_repair_order_part_listed_product BEFORE INSERT OR UPDATE OF variant_id ON repair_order_parts
    FOR EACH ROW EXECUTE FUNCTION require_listed_service_product();

-- Changing the switch must never hide goods that are still on the shelf.
CREATE OR REPLACE FUNCTION guard_shop_product_switch() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE remaining INTEGER;
BEGIN
    IF NEW.share_merchant_products IS NOT DISTINCT FROM OLD.share_merchant_products THEN
        RETURN NEW;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('shop-products:' || NEW.id::text, 0));
    SELECT count(DISTINCT v.product_id) INTO remaining
      FROM inventory_balances b
      JOIN locations l ON l.merchant_id = b.merchant_id AND l.id = b.location_id
      JOIN product_variants v ON v.merchant_id = b.merchant_id AND v.id = b.variant_id
     WHERE b.merchant_id = NEW.merchant_id AND l.shop_id = NEW.id
       AND (b.quantity_on_hand <> 0 OR b.quantity_reserved <> 0)
       AND (v.owner_shop_id IS NOT NULL) = NEW.share_merchant_products;
    IF remaining > 0 THEN
        RAISE EXCEPTION 'This shop still has stock of % product(s) that it would no longer see. Move or reduce that stock to zero first.', remaining;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_shop_product_switch ON shops;
CREATE TRIGGER trg_shop_product_switch BEFORE UPDATE OF share_merchant_products ON shops
    FOR EACH ROW EXECUTE FUNCTION guard_shop_product_switch();

-- Changes of a shop's own products are only sent to devices of that shop.
CREATE OR REPLACE FUNCTION scope_catalog_sync_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.shop_id IS NULL AND NEW.entity_type = 'CATALOG_PRODUCT' THEN
        SELECT p.owner_shop_id INTO NEW.shop_id FROM products p
         WHERE p.merchant_id = NEW.merchant_id AND p.id = NEW.entity_id;
    ELSIF NEW.shop_id IS NULL AND NEW.entity_type = 'CATALOG_VARIANT' THEN
        SELECT p.owner_shop_id INTO NEW.shop_id FROM products p
         WHERE p.merchant_id = NEW.merchant_id AND p.id = NULLIF(NEW.payload->>'product_id','')::uuid;
    ELSIF NEW.shop_id IS NULL AND NEW.entity_type = 'PRODUCT_PRICE' THEN
        SELECT v.owner_shop_id INTO NEW.shop_id FROM product_variants v
         WHERE v.merchant_id = NEW.merchant_id AND v.id = NULLIF(NEW.payload->>'variant_id','')::uuid;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_sync_change_catalog_scope ON sync_changes;
CREATE TRIGGER trg_sync_change_catalog_scope BEFORE INSERT ON sync_changes
    FOR EACH ROW EXECUTE FUNCTION scope_catalog_sync_change();
