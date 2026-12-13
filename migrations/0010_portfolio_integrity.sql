-- Retain previous versions inside the same transaction as each financial write.
CREATE TABLE portfolio_change_history (
  id INTEGER PRIMARY KEY,
  entity TEXT NOT NULL,
  record_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('update', 'delete')),
  changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  previous_record TEXT NOT NULL CHECK (json_valid(previous_record))
) STRICT;
CREATE INDEX portfolio_history_record ON portfolio_change_history(entity, record_id, id);

ALTER TABLE deposits ADD COLUMN record_version INTEGER NOT NULL DEFAULT 1;
CREATE TRIGGER deposits_history_update AFTER UPDATE ON deposits
BEGIN
  INSERT INTO portfolio_change_history (entity, record_id, operation, previous_record)
  VALUES ('deposits', CAST(OLD.id AS TEXT), 'update', json_object(
      'id', OLD.id, 'institution', OLD.institution, 'currency', OLD.currency,
      'principal', OLD.principal, 'rate', OLD.rate, 'opened', OLD.opened,
      'matures', OLD.matures, 'payout', OLD.payout, 'redeemed', OLD.redeemed,
      'notes', OLD.notes, 'account_reference', OLD.account_reference, 'matured', OLD.matured,
      'interest_waived', OLD.interest_waived, 'record_version', OLD.record_version
  ));
END;
CREATE TRIGGER deposits_history_delete AFTER DELETE ON deposits
BEGIN
  INSERT INTO portfolio_change_history (entity, record_id, operation, previous_record)
  VALUES ('deposits', CAST(OLD.id AS TEXT), 'delete', json_object(
      'id', OLD.id, 'institution', OLD.institution, 'currency', OLD.currency,
      'principal', OLD.principal, 'rate', OLD.rate, 'opened', OLD.opened,
      'matures', OLD.matures, 'payout', OLD.payout, 'redeemed', OLD.redeemed,
      'notes', OLD.notes, 'account_reference', OLD.account_reference, 'matured', OLD.matured,
      'interest_waived', OLD.interest_waived, 'record_version', OLD.record_version
  ));
END;

ALTER TABLE stock_trades ADD COLUMN record_version INTEGER NOT NULL DEFAULT 1;
CREATE TRIGGER stock_trades_history_update AFTER UPDATE ON stock_trades
BEGIN
  INSERT INTO portfolio_change_history (entity, record_id, operation, previous_record)
  VALUES ('stock_trades', CAST(OLD.id AS TEXT), 'update', json_object(
      'id', OLD.id, 'security', OLD.security, 'trade_date', OLD.trade_date,
      'type', OLD.type, 'quantity', OLD.quantity, 'price', OLD.price,
      'brokerage', OLD.brokerage, 'charges', OLD.charges, 'exchange', OLD.exchange,
      'broker', OLD.broker, 'notes', OLD.notes, 'split_from', OLD.split_from,
      'split_to', OLD.split_to, 'total_charges', OLD.total_charges, 'net_amount', OLD.net_amount,
      'broker_account_id', OLD.broker_account_id, 'record_version', OLD.record_version
  ));
END;
CREATE TRIGGER stock_trades_history_delete AFTER DELETE ON stock_trades
BEGIN
  INSERT INTO portfolio_change_history (entity, record_id, operation, previous_record)
  VALUES ('stock_trades', CAST(OLD.id AS TEXT), 'delete', json_object(
      'id', OLD.id, 'security', OLD.security, 'trade_date', OLD.trade_date,
      'type', OLD.type, 'quantity', OLD.quantity, 'price', OLD.price,
      'brokerage', OLD.brokerage, 'charges', OLD.charges, 'exchange', OLD.exchange,
      'broker', OLD.broker, 'notes', OLD.notes, 'split_from', OLD.split_from,
      'split_to', OLD.split_to, 'total_charges', OLD.total_charges, 'net_amount', OLD.net_amount,
      'broker_account_id', OLD.broker_account_id, 'record_version', OLD.record_version
  ));
END;

ALTER TABLE mutual_fund_transactions ADD COLUMN record_version INTEGER NOT NULL DEFAULT 1;
CREATE TRIGGER mutual_fund_transactions_history_update AFTER UPDATE ON mutual_fund_transactions
BEGIN
  INSERT INTO portfolio_change_history (entity, record_id, operation, previous_record)
  VALUES ('mutual_fund_transactions', CAST(OLD.id AS TEXT), 'update', json_object(
      'id', OLD.id, 'scheme_code', OLD.scheme_code, 'trade_date', OLD.trade_date,
      'type', OLD.type, 'units', OLD.units, 'nav', OLD.nav,
      'amount', OLD.amount, 'stamp_duty', OLD.stamp_duty, 'charges', OLD.charges,
      'gst', OLD.gst, 'net_amount', OLD.net_amount, 'folio', OLD.folio,
      'order_id', OLD.order_id, 'notes', OLD.notes, 'record_version', OLD.record_version
  ));
END;
CREATE TRIGGER mutual_fund_transactions_history_delete AFTER DELETE ON mutual_fund_transactions
BEGIN
  INSERT INTO portfolio_change_history (entity, record_id, operation, previous_record)
  VALUES ('mutual_fund_transactions', CAST(OLD.id AS TEXT), 'delete', json_object(
      'id', OLD.id, 'scheme_code', OLD.scheme_code, 'trade_date', OLD.trade_date,
      'type', OLD.type, 'units', OLD.units, 'nav', OLD.nav,
      'amount', OLD.amount, 'stamp_duty', OLD.stamp_duty, 'charges', OLD.charges,
      'gst', OLD.gst, 'net_amount', OLD.net_amount, 'folio', OLD.folio,
      'order_id', OLD.order_id, 'notes', OLD.notes, 'record_version', OLD.record_version
  ));
END;

-- Empty folios form a distinct legacy bucket. Keep the original folio text.
DROP TRIGGER fund_trade_insert;
DROP TRIGGER fund_trade_update;
DROP TRIGGER fund_trade_delete;
DROP VIEW mutual_fund_unit_balances;

CREATE INDEX mutual_fund_folio_order
  ON mutual_fund_transactions(scheme_code, trim(folio), trade_date, id);

CREATE VIEW mutual_fund_unit_balances AS
  SELECT scheme_code, trim(folio) AS folio_key,
    SUM(CASE WHEN type IN ('sell','redemption') THEN -units ELSE units END)
      OVER (PARTITION BY scheme_code, trim(folio) ORDER BY trade_date, id ROWS UNBOUNDED PRECEDING) AS units
  FROM mutual_fund_transactions;

CREATE TRIGGER fund_trade_insert AFTER INSERT ON mutual_fund_transactions
WHEN EXISTS (
  SELECT 1 FROM mutual_fund_unit_balances
  WHERE scheme_code = NEW.scheme_code AND folio_key = trim(NEW.folio) AND units < 0
)
BEGIN SELECT RAISE(ABORT, 'insufficient mutual fund units'); END;

CREATE TRIGGER fund_trade_update AFTER UPDATE ON mutual_fund_transactions
WHEN EXISTS (
  SELECT 1 FROM mutual_fund_unit_balances
  WHERE units < 0 AND (
    (OLD.type NOT IN ('sell','redemption') AND scheme_code = OLD.scheme_code AND folio_key = trim(OLD.folio)) OR
    (scheme_code = NEW.scheme_code AND folio_key = trim(NEW.folio))
  )
)
BEGIN SELECT RAISE(ABORT, 'insufficient mutual fund units'); END;

CREATE TRIGGER fund_trade_delete AFTER DELETE ON mutual_fund_transactions
WHEN OLD.type NOT IN ('sell','redemption') AND EXISTS (
  SELECT 1 FROM mutual_fund_unit_balances
  WHERE scheme_code = OLD.scheme_code AND folio_key = trim(OLD.folio) AND units < 0
)
BEGIN SELECT RAISE(ABORT, 'insufficient mutual fund units'); END;
