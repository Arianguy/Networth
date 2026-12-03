CREATE TABLE stock_broker_accounts (
  id INTEGER PRIMARY KEY,
  broker TEXT NOT NULL COLLATE NOCASE,
  account_reference TEXT NOT NULL COLLATE NOCASE,
  UNIQUE (broker, account_reference)
) STRICT;

ALTER TABLE stock_trades ADD COLUMN broker_account_id INTEGER REFERENCES stock_broker_accounts(id);
