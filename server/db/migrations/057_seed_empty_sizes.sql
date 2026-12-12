-- The two usual sizes of empties, remembered ahead so nobody types them as a new size:
-- Kasalo at 124.00 a case and 8z at 90.00 a case (the family's own words and rates).
--
-- Only added when absent. A size someone already remembered under either name keeps
-- the name and deposit it has; nothing is ever overwritten, and a second run adds
-- nothing. Any other size is still added from the app with "+ New size…".
INSERT INTO supplier_empty_sizes (name_key, name, deposit_per_case)
VALUES ('kasalo', 'Kasalo', 124.00),
       ('8z', '8z', 90.00)
ON CONFLICT (name_key) DO NOTHING;
