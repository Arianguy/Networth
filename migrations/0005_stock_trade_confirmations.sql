ALTER TABLE stock_trades ADD COLUMN total_charges INTEGER CHECK (total_charges >= 0);
ALTER TABLE stock_trades ADD COLUMN net_amount INTEGER CHECK (net_amount >= 0);
