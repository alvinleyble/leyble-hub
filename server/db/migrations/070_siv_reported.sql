-- 070 — When an SIV that differs from the AR was last reported to Coca-Cola.
--
-- An SIV whose check says Differs (lib/partnerKonnectCheck.js) has a Report button: it
-- opens WhatsApp on the device with the message and the SIV's photos ready, and the
-- person picks the group and sends it from their own WhatsApp. Tapping it records the
-- moment here, so every device shows "Reported <day>" on the SIV and its line.
--
-- The Hub knows the button was tapped, not that the message was sent: the person can
-- still back out of WhatsApp. That limit was told to the owner and accepted.
--
--   reported_at   NULL   never reported
--                 set    the last time Report was tapped (the device's time, sent with
--                        the request; never later than the server's clock)
--   reported_by   who tapped it last
--
-- Tapping again later moves the day forward, never back: a report queued on a device
-- that was offline and sent after a newer one leaves the newer one standing.
--
-- Additive and correct standing alone (ADR 0014): two nullable columns; a server that
-- does not know them never reads or writes them. Every statement is guarded so a re-run
-- is a no-op (reference: 040).

ALTER TABLE supplier_deliveries ADD COLUMN IF NOT EXISTS reported_at TIMESTAMPTZ;
ALTER TABLE supplier_deliveries ADD COLUMN IF NOT EXISTS reported_by INT REFERENCES users(id) ON DELETE SET NULL;
