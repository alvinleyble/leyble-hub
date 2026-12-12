-- A Cancelled case no longer needs a reason (Incoming Supplies, fewer fields to fill).
--
-- Money and stock take a Cancelled case off exactly as a BO case, so the app stopped
-- asking why. Migration 053's check required a reason whenever cancelled_cases > 0;
-- this keeps the rest of it — a reason, when one is given (an older app still sends
-- one), must still be one of the four — and drops only that requirement. Every stored
-- row already passes the looser check. Re-running it is a no-op: the end state is the
-- same whichever path a database arrives by.
ALTER TABLE supplier_delivery_items DROP CONSTRAINT IF EXISTS supplier_delivery_items_cancel_reason;
ALTER TABLE supplier_delivery_items ADD CONSTRAINT supplier_delivery_items_cancel_reason
  CHECK (cancel_reason IS NULL OR cancel_reason IN ('wrong_item', 'wrong_booking', 'sotex', 'other'));
