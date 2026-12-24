-- 0059: refunds of confirmed orders, promotions of past sales, and the indexes
-- behind history, reports and cascading deletes. Safe to replay.

-- A captured payment can be returned in full before an order is fulfilled: a
-- confirmed Telegram order, or the deposit of a repair that is not finished.
CREATE OR REPLACE FUNCTION validate_order_status_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status = OLD.status THEN RETURN NEW; END IF;
    IF NOT ((OLD.status = 'DRAFT' AND NEW.status IN ('PENDING_PAYMENT','CANCELLED'))
        OR (OLD.status = 'DRAFT' AND OLD.channel = 'TELEGRAM' AND NEW.status = 'CONFIRMED')
        OR (OLD.status = 'PENDING_PAYMENT' AND NEW.status IN ('CONFIRMED','CANCELLED'))
        OR (OLD.status = 'PENDING_PAYMENT' AND OLD.channel = 'SERVICE' AND NEW.status = 'REFUNDED')
        OR (OLD.status = 'CONFIRMED' AND NEW.status IN ('PROCESSING','CANCELLED','REFUNDED'))
        OR (OLD.status = 'PROCESSING' AND NEW.status IN ('PARTIALLY_FULFILLED','FULFILLED','CANCELLED','REFUNDED'))
        OR (OLD.status = 'PARTIALLY_FULFILLED' AND NEW.status IN ('FULFILLED','CANCELLED','REFUNDED'))
        OR (OLD.status IN ('FULFILLED','CANCELLED') AND NEW.status = 'REFUNDED')) THEN
        RAISE EXCEPTION 'Invalid order status transition: % -> %', OLD.status, NEW.status;
    END IF;
    RETURN NEW;
END;
$$;

-- A sale made offline, or corrected later, keeps the promotion it was made with
-- although the promotion has ended or reached its limit since. The transaction
-- says so through app.past_promotion; new sales are checked as before.
-- Table checks cannot make that difference, so the trigger alone keeps the limit.
DO $$
DECLARE item RECORD;
BEGIN
    FOR item IN SELECT conname, conrelid::regclass AS relation FROM pg_constraint
        WHERE contype = 'c' AND conrelid IN ('promotions'::regclass, 'promotion_codes'::regclass)
          AND pg_get_constraintdef(oid) LIKE '%redemption_count <= usage_limit%'
    LOOP
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', item.relation, item.conname);
    END LOOP;
END;
$$;
CREATE OR REPLACE FUNCTION redeem_promotion() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE promo RECORD; code RECORD; now_at TIMESTAMPTZ := now();
        past BOOLEAN := COALESCE(current_setting('app.past_promotion', true), '') = 'on';
BEGIN
    SELECT * INTO promo FROM promotions
    WHERE merchant_id = NEW.merchant_id AND id = NEW.promotion_id FOR UPDATE;
    IF NOT FOUND OR (NOT past AND (NOT promo.is_active
       OR (promo.starts_at IS NOT NULL AND promo.starts_at > now_at)
       OR (promo.ends_at IS NOT NULL AND promo.ends_at <= now_at)
       OR (promo.usage_limit IS NOT NULL AND promo.redemption_count >= promo.usage_limit))) THEN
        RAISE EXCEPTION 'Promotion is not available for redemption';
    END IF;

    IF NEW.code_id IS NOT NULL THEN
        SELECT * INTO code FROM promotion_codes
        WHERE merchant_id = NEW.merchant_id AND id = NEW.code_id AND promotion_id = NEW.promotion_id
        FOR UPDATE;
        IF NOT FOUND OR (NOT past AND (NOT code.is_active
           OR (code.usage_limit IS NOT NULL AND code.redemption_count >= code.usage_limit))) THEN
            RAISE EXCEPTION 'Promotion code is not available for redemption';
        END IF;
        UPDATE promotion_codes SET redemption_count = redemption_count + 1
        WHERE merchant_id = NEW.merchant_id AND id = NEW.code_id;
    END IF;

    IF EXISTS (
        SELECT 1 FROM promotion_products
         WHERE merchant_id = NEW.merchant_id AND promotion_id = NEW.promotion_id
    ) AND NOT EXISTS (
        SELECT 1
          FROM order_lines ol
         WHERE ol.merchant_id = NEW.merchant_id
           AND ol.order_id = NEW.order_id
           AND ol.variant_id IS NOT NULL
           AND promotion_applies_to_variant(NEW.merchant_id, NEW.promotion_id, ol.variant_id)
    ) THEN
        RAISE EXCEPTION 'Promotion is not applicable to any product on the order';
    END IF;

    UPDATE promotions SET redemption_count = redemption_count + 1, updated_at = now_at
    WHERE merchant_id = NEW.merchant_id AND id = NEW.promotion_id;
    RETURN NEW;
END;
$$;

-- Repairs whose payments were all returned while the order stayed open.
UPDATE orders o SET status = 'REFUNDED'
  FROM service_orders so
  JOIN repair_orders ro ON ro.merchant_id = so.merchant_id AND ro.service_order_id = so.id
 WHERE so.merchant_id = o.merchant_id AND so.order_id = o.id AND o.channel = 'SERVICE'
   AND ro.status = 'REFUNDED' AND o.status IN ('PENDING_PAYMENT','CONFIRMED','PROCESSING','PARTIALLY_FULFILLED');

-- Foreign keys without an index: every delete or lookup from the other side
-- read the whole table.
CREATE INDEX IF NOT EXISTS idx_barcode_registry_product ON barcode_registry(merchant_id, product_id) WHERE product_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_barcode_registry_variant ON barcode_registry(merchant_id, variant_id) WHERE variant_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_barcode_registry_asset ON barcode_registry(merchant_id, asset_id) WHERE asset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_barcode_registry_batch ON barcode_registry(merchant_id, batch_id) WHERE batch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_delivery ON orders(merchant_id, delivery_id) WHERE delivery_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_payment_type ON orders(merchant_id, payment_type_id) WHERE payment_type_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_pos_session ON orders(merchant_id, pos_session_id) WHERE pos_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payments_payment_type ON payments(merchant_id, payment_type_id) WHERE payment_type_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inventory_cost_layers_receipt_movement ON inventory_cost_layers(merchant_id, receipt_movement_id);
CREATE INDEX IF NOT EXISTS idx_inventory_cost_layers_variant ON inventory_cost_layers(merchant_id, variant_id);
CREATE INDEX IF NOT EXISTS idx_inventory_cost_layers_receipt_line ON inventory_cost_layers(merchant_id, receipt_line_id) WHERE receipt_line_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inventory_cost_layers_transfer ON inventory_cost_layers(merchant_id, transferred_from_layer_id) WHERE transferred_from_layer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inventory_movements_reverses ON inventory_movements(merchant_id, reverses_movement_id) WHERE reverses_movement_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inventory_movements_occurred ON inventory_movements(merchant_id, occurred_at DESC, id);
CREATE INDEX IF NOT EXISTS idx_promotion_products_promotion ON promotion_products(merchant_id, promotion_id);
CREATE INDEX IF NOT EXISTS idx_promotion_products_variant ON promotion_products(merchant_id, variant_id) WHERE variant_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_promotion_codes_promotion ON promotion_codes(merchant_id, promotion_id);
CREATE INDEX IF NOT EXISTS idx_order_promotions_promotion ON order_promotions(merchant_id, promotion_id);
CREATE INDEX IF NOT EXISTS idx_repair_order_images_order ON repair_order_images(merchant_id, repair_order_id);
CREATE INDEX IF NOT EXISTS idx_repair_order_images_work_item ON repair_order_images(merchant_id, work_item_id) WHERE work_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_repair_payment_allocations_repair ON repair_payment_allocations(merchant_id, repair_order_id);
CREATE INDEX IF NOT EXISTS idx_repair_orders_promotion ON repair_orders(merchant_id, promotion_id) WHERE promotion_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_service_appointments_order ON service_appointments(merchant_id, service_order_id);
CREATE INDEX IF NOT EXISTS idx_service_appointments_shop ON service_appointments(merchant_id, shop_id);
