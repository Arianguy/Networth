# Personal portfolio plan

1. Build a React Dashboard and Fixed Deposits workspace. Show tracked principal and maturity figures grouped by currency, and surface the next scheduled maturities. The first release covers fixed deposits only, so its totals cover tracked deposits rather than all assets and liabilities.
2. Use Workers Static Assets for the frontend, a Worker for the API, and D1 for deposit storage. Store principal in minor units and dates as calendar dates. Match Banko’s fixed-deposit formulas and lifecycle as described below.
3. Use the existing Cloudflare account's free plans and a workers.dev hostname. Protect the entire app with Cloudflare Access and a single approved account email. Verify Access JWTs inside the Worker and disable preview URLs. D1 provides all persistent app storage.
4. Build and test the app locally, apply the D1 migration, deploy, and verify that anonymous requests cannot access the dashboard or API. Start the production database empty.

[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [Zero Trust plans](https://www.cloudflare.com/plans/zero-trust-services/)

## Banko fixed-deposit parity

Reference implementation is the Laravel `Banko` project. Inertia resolves `resources/js/pages/FixedDeposits/Index.tsx` for the live page, with persistence in `FixedDepositController.php` and portfolio totals in `DashboardController.php`.

- Capture bank, account reference, principal, bank-provided maturity amount, dates, and quoted annual rate. Compute term as maturity date minus start date in calendar days and total interest as maturity amount minus principal. Calculate interest by Indian financial year in a future Taxation page.
- Keep deposits active through their maturity date until explicitly marked matured or closed. Mark matured becomes available on the maturity date. Closing when Banko’s rounded-up elapsed-day count is below 365 sets total interest to zero.
- Sum active principal and full unrealized interest by bank and currency. Keep matured and closed records in the archive.
- Use INR automatically for new deposits and bank accounts. Preserve the recorded currency of existing records. Apply the SQL migrations to D1 in order. Preserve existing local rows, including prior redemptions as closed records. Existing records without a maturity amount display blank interest until completed.
- Run and verify locally first. The Cloudflare deployment phase follows separately.

## Bank directory and balance updates

- Match the Banko Add Deposit fields and let users add a bank from that form. Seed the bank directory from existing deposit names.
- Save dated balance snapshots by bank account. Support creating accounts and recording multiple balances in one atomic update. Show the latest saved balance for each account.

## Stocks and future Taxation

Banko's `EquityHoldingController.php` and `EquityHolding/Index.tsx` are the reference for chronological FIFO holdings, transaction history, brokerage and charges, bonus shares, splits, and realised gains or losses.

- Record whole-share INR transactions for a security identified by a stable symbol or ISIN. Keep trade date, deterministic same-day sequence, exchange, broker, quantity, price, total charges, net amount and notes. Preserve the trade-email amounts independently of calculated gross; retain legacy brokerage and other charges for existing records. Use the same security key across exchanges when it represents the same security.
- Replay trades by date and sequence for each security. Consume the oldest open acquisition lots within the broker account first. Keep prior unassigned trades together until explicitly reassigned. Buy lots include transaction costs, bonuses open new zero-cost lots, and splits adjust existing lot quantities without changing their cost or acquisition dates. Reject sales that exceed the available holding and edits that invalidate later trades.
- Keep realised gains and losses reproducible from original transactions and matched lots. Each lot allocation records the buy and sale IDs, acquisition and sale dates, quantity, cost basis, sale proceeds and allocated charges in paise. Use these sale-date records as input to the future Taxation page, along with any additional tax-specific adjustments and classifications that page requires.
- Keep portfolio P&L separate from tax calculations. The future Taxation page will group records by the Indian financial year ending 31 March and apply its own holding-period, deductible-cost and other rules after those requirements are defined. Keep past transaction changes reviewable before producing tax reports.
- Refresh dated quotes on demand from Yahoo Finance. Keep manual quotes available. Show open holdings, realised sales including fully sold positions, and the trade register. Store Yahoo Finance dividend events and estimate entitlement from the share ledger on each ex-date. Future taxation work can reconcile these estimates to actual receipts, payment dates, withholding, and corporate actions.

## Mutual funds

Banko's `MutualFundController.php` and `MutualFunds/Index.tsx` are the reference for recording transactions, expanding scheme holdings, refreshing NAVs, and reviewing sold history.

- Save schemes by AMFI code with a dated NAV, and search the AMFI report by name, code, or ISIN. Support manual scheme entry. Sync portfolio schemes on demand.
- Record buys, SIPs, dividend reinvestments, sells, and redemptions with six decimal places for units and NAV, and paise for statement amounts. Store folio, order ID, charges, and notes.
- Replay by scheme and folio, ordered by transaction date and ID. Match sales to FIFO acquisition lots and reject changes that leave any historical unit balance negative. Display a missing NAV as unavailable.
- Retain acquisition and sale dates, units, allocated cost and proceeds, and realised gains or losses for a future Taxation page. Keep tax classification out of the portfolio ledger.
