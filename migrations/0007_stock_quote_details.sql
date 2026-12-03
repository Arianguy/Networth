ALTER TABLE stock_quotes ADD COLUMN previous_close INTEGER CHECK (previous_close > 0);
ALTER TABLE stock_quotes ADD COLUMN week_52_low INTEGER CHECK (week_52_low > 0);
ALTER TABLE stock_quotes ADD COLUMN week_52_high INTEGER CHECK (week_52_high > 0);
