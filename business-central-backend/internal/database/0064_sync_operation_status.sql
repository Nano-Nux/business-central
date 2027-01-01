-- 0064: the version check of a device's operation runs only when it arrives.
-- It also ran when the server marked the operation APPLIED. By then the
-- operation had moved the version itself, so a successful change was recorded as
-- CONFLICT, and a device that missed the first answer was told it had failed.
-- Safe to replay.
CREATE OR REPLACE FUNCTION validate_sync_operation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_version BIGINT;
BEGIN
    IF NEW.status = 'APPLIED' THEN
        NEW.applied_at := COALESCE(NEW.applied_at, now());
    ELSE
        NEW.applied_at := NULL;
    END IF;
    IF TG_OP = 'INSERT' AND NEW.status IN ('PENDING','APPLIED') THEN
        SELECT version INTO current_version FROM sync_entity_versions WHERE merchant_id=NEW.merchant_id AND entity_type=NEW.entity_type AND entity_id=NEW.entity_id;
        IF NEW.operation_type='CREATE' AND current_version IS NOT NULL THEN
            NEW.status := 'CONFLICT';
        ELSIF NEW.operation_type<>'CREATE' AND current_version IS NOT NULL AND NEW.base_version IS DISTINCT FROM current_version THEN
            NEW.status := 'CONFLICT';
        ELSIF NEW.operation_type<>'CREATE' AND current_version IS NULL AND NEW.base_version IS NOT NULL AND NEW.base_version > 0 THEN
            NEW.status := 'CONFLICT';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
