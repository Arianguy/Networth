# Personal portfolio plan

1. Build a React Dashboard and Fixed Deposits workspace. Show tracked principal and maturity figures grouped by currency, and surface the next scheduled maturities. The first release covers fixed deposits only, so its totals cover tracked deposits rather than all assets and liabilities.
2. Use Workers Static Assets for the frontend, a Worker for the API, and D1 for deposit storage. Store principal in minor units and dates as calendar dates. Match Banko’s fixed-deposit formulas and lifecycle as described below.
3. Use the existing Cloudflare account's free plans and a workers.dev hostname. Protect the entire app with Cloudflare Access and a single approved account email. Verify Access JWTs inside the Worker and disable preview URLs. D1 provides all persistent app storage.
4. Build and test the app locally, apply the D1 migration, deploy, and verify that anonymous requests cannot access the dashboard or API. Start the production database empty.

[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [Zero Trust plans](https://www.cloudflare.com/plans/zero-trust-services/)

## Banko fixed-deposit parity

Reference implementation is the Laravel `Banko` project. Inertia resolves `resources/js/pages/FixedDeposits/Index.tsx` for the live page, with persistence in `FixedDepositController.php` and portfolio totals in `DashboardController.php`.

- Capture bank, account reference, principal, bank-provided maturity amount, dates, and quoted annual rate. Compute term from calendar days including both the start and maturity dates and total interest from maturity amount minus principal. Calculate interest by Indian financial year in a future Taxation page.
- Keep deposits active through their maturity date until explicitly marked matured or closed. Mark matured becomes available on the maturity date. Closing when Banko’s rounded-up elapsed-day count is below 365 sets total interest to zero.
- Sum active principal and full unrealized interest by bank and currency. Keep matured and closed records in the archive.
- Use INR automatically for new deposits and bank accounts. Preserve the recorded currency of existing records. Apply the SQL migrations to D1 in order. Preserve existing local rows, including prior redemptions as closed records. Existing records without a maturity amount display blank interest until completed.
- Run and verify locally first. The Cloudflare deployment phase follows separately.

## Bank directory and balance updates

- Match the Banko Add Deposit fields and let users add a bank from that form. Seed the bank directory from existing deposit names.
- Save dated balance snapshots by bank account. Support creating accounts and recording multiple balances in one atomic update. Show the latest saved balance for each account.
