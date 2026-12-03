CREATE TABLE stock_ledger_revision (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO stock_ledger_revision (id) VALUES (1);

CREATE TABLE stock_trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  security TEXT NOT NULL,
  trade_date TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('buy', 'sell', 'bonus', 'split')),
  quantity INTEGER NOT NULL CHECK (quantity >= 0),
  price INTEGER NOT NULL CHECK (price >= 0),
  brokerage INTEGER NOT NULL CHECK (brokerage >= 0),
  charges INTEGER NOT NULL CHECK (charges >= 0),
  exchange TEXT NOT NULL,
  broker TEXT NOT NULL,
  notes TEXT NOT NULL,
  split_from INTEGER NOT NULL CHECK (split_from >= 0),
  split_to INTEGER NOT NULL CHECK (split_to >= 0)
) STRICT;

CREATE INDEX stock_trades_order ON stock_trades(trade_date, id);

CREATE TRIGGER stock_trade_added AFTER INSERT ON stock_trades BEGIN
  UPDATE stock_ledger_revision SET revision = revision + 1 WHERE id = 1;
END;
CREATE TRIGGER stock_trade_changed AFTER UPDATE ON stock_trades BEGIN
  UPDATE stock_ledger_revision SET revision = revision + 1 WHERE id = 1;
END;
CREATE TRIGGER stock_trade_deleted AFTER DELETE ON stock_trades BEGIN
  UPDATE stock_ledger_revision SET revision = revision + 1 WHERE id = 1;
END;

CREATE TABLE stock_quotes (
  security TEXT PRIMARY KEY,
  quote_date TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price > 0)
) STRICT;
