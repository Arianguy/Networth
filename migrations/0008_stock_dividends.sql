CREATE TABLE stock_dividend_events (
  security TEXT NOT NULL,
  ex_date TEXT NOT NULL,
  amount_micros INTEGER NOT NULL CHECK (amount_micros > 0),
  PRIMARY KEY (security, ex_date)
) STRICT;

CREATE TABLE stock_dividend_sync (
  security TEXT PRIMARY KEY,
  from_date TEXT NOT NULL,
  through_date TEXT NOT NULL
) STRICT;
