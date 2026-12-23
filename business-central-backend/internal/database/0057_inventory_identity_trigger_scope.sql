-- Scope table-specific trigger fields and preserve complete asset/serial links.
-- Keep tenant/variant validation, immutability and authorized order corrections.

CREATE OR REPLACE FUNCTION validate_inventory_identity_scope() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE movement_variant UUID; referenced_variant UUID; serial_variant UUID; batch_variant UUID;
BEGIN
    IF TG_TABLE_NAME = 'inventory_serials' THEN
        IF NEW.batch_id IS NOT NULL THEN
            SELECT variant_id INTO batch_variant FROM inventory_batches
            WHERE merchant_id = NEW.merchant_id AND id = NEW.batch_id;
            IF batch_variant IS DISTINCT FROM NEW.variant_id THEN
                RAISE EXCEPTION 'Inventory serial batch and variant must match';
            END IF;
        END IF;
    ELSIF TG_TABLE_NAME = 'inventory_assets' THEN
        IF NEW.serial_id IS NOT NULL THEN
            SELECT variant_id INTO serial_variant FROM inventory_serials
            WHERE merchant_id = NEW.merchant_id AND id = NEW.serial_id;
            IF serial_variant IS DISTINCT FROM NEW.variant_id THEN
                RAISE EXCEPTION 'Inventory asset serial and variant must match';
            END IF;
        END IF;
    ELSIF TG_TABLE_NAME = 'inventory_movement_batches' THEN
        SELECT variant_id INTO movement_variant FROM inventory_movements
        WHERE merchant_id = NEW.merchant_id AND id = NEW.movement_id;
        SELECT variant_id INTO referenced_variant FROM inventory_batches
        WHERE merchant_id = NEW.merchant_id AND id = NEW.batch_id;
        IF movement_variant IS DISTINCT FROM referenced_variant THEN
            RAISE EXCEPTION 'Inventory movement batch and movement variant must match';
        END IF;
    ELSIF TG_TABLE_NAME = 'inventory_movement_serials' THEN
        SELECT variant_id INTO movement_variant FROM inventory_movements
        WHERE merchant_id = NEW.merchant_id AND id = NEW.movement_id;
        SELECT variant_id INTO referenced_variant FROM inventory_serials
        WHERE merchant_id = NEW.merchant_id AND id = NEW.serial_id;
        IF movement_variant IS DISTINCT FROM referenced_variant THEN
            RAISE EXCEPTION 'Inventory movement serial and movement variant must match';
        END IF;
    ELSIF TG_TABLE_NAME = 'inventory_movement_assets' THEN
        SELECT variant_id INTO movement_variant FROM inventory_movements
        WHERE merchant_id = NEW.merchant_id AND id = NEW.movement_id;
        SELECT variant_id INTO referenced_variant FROM inventory_assets
        WHERE merchant_id = NEW.merchant_id AND id = NEW.asset_id;
        IF movement_variant IS DISTINCT FROM referenced_variant THEN
            RAISE EXCEPTION 'Inventory movement asset and movement variant must match';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION prevent_inventory_identity_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='UPDATE' AND order_purge_active() THEN RETURN NEW; END IF;
    IF pg_trigger_depth() > 1 THEN
        IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
    END IF;
    IF TG_OP = 'UPDATE' THEN
        IF TG_TABLE_NAME = 'inventory_assets' THEN
            IF NEW.variant_id IS NOT DISTINCT FROM OLD.variant_id
               AND NEW.location_id IS NOT DISTINCT FROM OLD.location_id
               AND NEW.serial_id IS NOT DISTINCT FROM OLD.serial_id
               AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
                RETURN NEW;
            END IF;
        END IF;
    END IF;
    RAISE EXCEPTION 'Inventory serials and assets cannot be manually moved or deleted';
END;
$$;

CREATE OR REPLACE FUNCTION apply_inventory_asset_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE movement RECORD; current_location UUID; current_status VARCHAR(20);
BEGIN
    SELECT * INTO movement FROM inventory_movements
     WHERE merchant_id = NEW.merchant_id AND id = NEW.movement_id;
    SELECT location_id, status INTO current_location, current_status
      FROM inventory_assets
     WHERE merchant_id = NEW.merchant_id AND id = NEW.asset_id
     FOR UPDATE;
    IF movement.source_location_id IS NOT NULL
       AND (current_location IS DISTINCT FROM movement.source_location_id
            OR current_status IN ('SOLD','RETIRED','LOST')) THEN
        RAISE EXCEPTION 'Asset is not available at the movement source location';
    END IF;
    -- An asset's serial is derived identity, so every asset movement carries
    -- the matching serial trace link before either identity changes location.
    INSERT INTO inventory_movement_serials(merchant_id,movement_id,serial_id)
    SELECT NEW.merchant_id,NEW.movement_id,a.serial_id FROM inventory_assets a
    WHERE a.merchant_id=NEW.merchant_id AND a.id=NEW.asset_id AND a.serial_id IS NOT NULL
    ON CONFLICT DO NOTHING;
    IF movement.movement_type = 'SALE' THEN
        UPDATE inventory_assets SET location_id = NULL, status = 'SOLD'
         WHERE merchant_id = NEW.merchant_id AND id = NEW.asset_id;
        UPDATE inventory_serials
           SET location_id = NULL, status = 'SOLD'
         WHERE merchant_id = NEW.merchant_id
           AND id = (SELECT serial_id FROM inventory_assets WHERE merchant_id = NEW.merchant_id AND id = NEW.asset_id);
    ELSIF movement.destination_location_id IS NOT NULL THEN
        UPDATE inventory_assets SET location_id = movement.destination_location_id, status = 'ACTIVE'
         WHERE merchant_id = NEW.merchant_id AND id = NEW.asset_id;
        UPDATE inventory_serials
           SET location_id = movement.destination_location_id, status = 'AVAILABLE'
         WHERE merchant_id = NEW.merchant_id
           AND id = (SELECT serial_id FROM inventory_assets WHERE merchant_id = NEW.merchant_id AND id = NEW.asset_id);
    END IF;
    RETURN NEW;
END;
$$;
