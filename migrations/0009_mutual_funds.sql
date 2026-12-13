CREATE TABLE mutual_funds (
  scheme_code TEXT PRIMARY KEY,
  scheme_name TEXT NOT NULL,
  fund_house TEXT NOT NULL,
  category TEXT NOT NULL,
  sub_category TEXT NOT NULL,
  nav INTEGER,
  nav_date TEXT,
  CHECK ((nav IS NULL AND nav_date IS NULL) OR (nav > 0 AND nav_date IS NOT NULL))
);

CREATE TABLE mutual_fund_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scheme_code TEXT NOT NULL REFERENCES mutual_funds(scheme_code),
  trade_date TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('buy','sip','dividend_reinvestment','sell','redemption')),
  units INTEGER NOT NULL CHECK (units > 0),
  nav INTEGER NOT NULL CHECK (nav > 0),
  amount INTEGER NOT NULL CHECK (amount > 0),
  stamp_duty INTEGER NOT NULL CHECK (stamp_duty >= 0),
  charges INTEGER NOT NULL CHECK (charges >= 0),
  gst INTEGER NOT NULL CHECK (gst >= 0),
  net_amount INTEGER NOT NULL CHECK (net_amount > 0),
  folio TEXT NOT NULL,
  order_id TEXT NOT NULL,
  notes TEXT NOT NULL
);
CREATE INDEX mutual_fund_trade_order ON mutual_fund_transactions(scheme_code, trade_date, id);

CREATE VIEW mutual_fund_unit_balances AS
  SELECT scheme_code, SUM(CASE WHEN type IN ('sell','redemption') THEN -units ELSE units END)
    OVER (PARTITION BY scheme_code ORDER BY trade_date, id ROWS UNBOUNDED PRECEDING) AS units
  FROM mutual_fund_transactions;

CREATE TRIGGER fund_trade_insert AFTER INSERT ON mutual_fund_transactions
WHEN EXISTS (SELECT 1 FROM mutual_fund_unit_balances WHERE scheme_code = NEW.scheme_code AND units < 0)
BEGIN SELECT RAISE(ABORT, 'insufficient mutual fund units'); END;

CREATE TRIGGER fund_trade_update AFTER UPDATE ON mutual_fund_transactions
WHEN EXISTS (SELECT 1 FROM mutual_fund_unit_balances WHERE scheme_code IN (OLD.scheme_code, NEW.scheme_code) AND units < 0)
BEGIN SELECT RAISE(ABORT, 'insufficient mutual fund units'); END;

CREATE TRIGGER fund_trade_delete AFTER DELETE ON mutual_fund_transactions
WHEN EXISTS (SELECT 1 FROM mutual_fund_unit_balances WHERE scheme_code = OLD.scheme_code AND units < 0)
BEGIN SELECT RAISE(ABORT, 'insufficient mutual fund units'); END;
