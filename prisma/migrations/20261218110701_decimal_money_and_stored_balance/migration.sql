-- Money is exact from here on: two decimals that a constraint can rely on.
-- DOUBLE PRECISION cannot: 0.3 - 0.1 - 0.2 is below zero in binary floating point.
ALTER TABLE "transactions" ALTER COLUMN "amount" SET DATA TYPE DECIMAL(18,2);

-- Every account stores the money it holds: completed incoming minus completed
-- outgoing transactions. The wallet service keeps it up to date with atomic
-- increments and decrements; this fills it in from the ledger written so far.
ALTER TABLE "accounts" ADD COLUMN     "balance" DECIMAL(18,2) NOT NULL DEFAULT 0;

UPDATE "accounts" AS "a"
SET "balance" = COALESCE((
  SELECT SUM(
    CASE
      WHEN "t"."status" = 'COMPLETED' AND "t"."account_to" = "a"."id" THEN "t"."amount"
      WHEN "t"."status" = 'COMPLETED' AND "t"."account_from" = "a"."id" THEN -"t"."amount"
      ELSE 0
    END)
  FROM "transactions" AS "t"
  WHERE "t"."account_to" = "a"."id" OR "t"."account_from" = "a"."id"
), 0);

-- The database itself refuses a negative balance, whatever the code does.
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_balance_non_negative" CHECK ("balance" >= 0);
