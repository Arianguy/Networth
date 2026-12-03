CREATE TABLE banks (
  name TEXT PRIMARY KEY COLLATE NOCASE
) STRICT;

INSERT OR IGNORE INTO banks (name)
SELECT trim(institution) FROM deposits WHERE trim(institution) <> '' ORDER BY institution;

CREATE TABLE bank_accounts (
  id INTEGER PRIMARY KEY,
  bank TEXT NOT NULL COLLATE NOCASE REFERENCES banks(name),
  account_number TEXT NOT NULL,
  account_type TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL,
  UNIQUE (bank, account_number)
) STRICT;

CREATE TABLE bank_balances (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES bank_accounts(id),
  update_date TEXT NOT NULL,
  balance INTEGER NOT NULL CHECK (balance >= 0)
) STRICT;

CREATE INDEX bank_balances_account_date ON bank_balances(account_id, update_date DESC, id DESC);
