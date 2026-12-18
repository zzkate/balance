-- The data migration inserted rows with explicit ids, which leaves the SERIAL
-- sequences at their start: the next insert without an id would reuse id 1
-- and fail on the primary key. Move each sequence past the highest id in use.
-- For an empty table MAX(id) is NULL and setval leaves the sequence untouched.
SELECT setval(pg_get_serial_sequence('"users"', 'id'), (SELECT MAX("id") FROM "users"));
SELECT setval(pg_get_serial_sequence('"accounts"', 'id'), (SELECT MAX("id") FROM "accounts"));
SELECT setval(pg_get_serial_sequence('"transactions"', 'id'), (SELECT MAX("id") FROM "transactions"));
