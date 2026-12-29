-- Every member whose change is allowed must be able to record it. The write
-- policy asked for tenant.write, so a role holding only membership.manage or
-- rbac.manage failed while saving its audit record. Safe to run more than once.
DROP POLICY IF EXISTS tenant_insert ON audit_events;
CREATE POLICY tenant_insert ON audit_events FOR INSERT WITH CHECK (
    (SELECT app_is_trusted_service())
    OR (merchant_id = (SELECT app_current_merchant_id())
        AND (SELECT app_can_read_tenant(app_current_merchant_id()))));
