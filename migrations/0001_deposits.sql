CREATE TABLE IF NOT EXISTS deposits (
  id TEXT PRIMARY KEY,
  institution TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  principal INTEGER NOT NULL CHECK (principal > 0),
  rate REAL NOT NULL CHECK (rate BETWEEN 0 AND 100),
  opened TEXT NOT NULL,
  matures TEXT NOT NULL CHECK (matures > opened),
  payout INTEGER CHECK (payout > 0),
  redeemed INTEGER NOT NULL DEFAULT 0 CHECK (redeemed IN (0,1)),
  notes TEXT NOT NULL DEFAULT ''
) STRICT;

CREATE INDEX IF NOT EXISTS deposits_maturity ON deposits(matures, id);
