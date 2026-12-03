ALTER TABLE deposits ADD COLUMN account_reference TEXT;
ALTER TABLE deposits ADD COLUMN matured INTEGER NOT NULL DEFAULT 0 CHECK (matured IN (0,1));
ALTER TABLE deposits ADD COLUMN interest_waived INTEGER NOT NULL DEFAULT 0 CHECK (interest_waived IN (0,1));
