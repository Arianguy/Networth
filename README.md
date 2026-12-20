# Networth

Networth is a personal portfolio app for tracking fixed deposits. The dashboard shows net worth, fixed deposits, and bank balances. The Fixed Deposits page shows upcoming maturities. Use the deposit register to add, edit, search, filter, mark matured, close, and delete deposits.

## Run locally

Requires Node.js 24 and npm.

```sh
npm ci
npm run dev
```

Open [Networth locally](http://127.0.0.1:5173). The development server listens on loopback and stores deposits in `.local/portfolio.sqlite`. Use `npm run build` to check the React production build.

New deposits and bank accounts use INR automatically. Enter the account reference and maturity amount provided by your bank. Networth counts both the start and maturity dates in the term. Total interest is the maturity amount less principal, subject to the early-closure rule. Once you mark a deposit matured or close it, it moves to the archive. The maturity action uses the Dubai calendar date.

## Banks and balances

Use **Add Bank** inside Add Deposit to save a bank and select it for that deposit. Open **Update Bank Balance** from Fixed Deposits to choose an update date, select or add bank accounts, and save one or more balances in a single update. Reopen the form to see each account’s latest balance.

## Cloudflare deployment

[PLAN.md](PLAN.md) covers the planned Workers, Static Assets, D1, and Cloudflare Access deployment. The project includes the D1 migration and a Worker with Cloudflare Access token validation. The production Worker uses the `networth` D1 database. Local portfolio records stay in SQLite until they are explicitly migrated.

```sh
npm ci
npx cf d1 migrations apply 4eaf31ae-6e67-4bca-a57c-d034588ea6d5 --dir migrations
npm run deploy
```

The deployed Worker uses Cloudflare Access. Its `ACCESS_ISSUER`, `ACCESS_AUD`, and `OWNER_EMAIL` bindings are stored as Worker secrets.

## Stocks

Use **Stocks** to record buys, sells, bonuses, and splits. Use one symbol or ISIN consistently for the same security, even if you trade it on more than one exchange. Stock suggestions search NSE’s public equity and SME lists by symbol, company name, and ISIN. The bundled starter catalog and your saved symbols remain available if NSE is unreachable. You can also enter a symbol manually. Enter total charges from your trade email. Net Amount fills in automatically and can be adjusted to match the email. Holdings show FIFO cost based on net amount paid and show average buy price from the recorded execution prices. Use **Add Account** to save broker accounts. Sales draw from the selected account’s FIFO lots. Older trades without an assigned broker account stay together until reassigned. Use **Sync Price** beside Stocks to fetch the latest available Yahoo Finance quote and trading date for every open holding. When a quote is unavailable, enter a dated price manually. Expand a holding to edit its individual open transactions.

**Sold History** includes partially and fully sold positions. Open **Matched lots** to see which acquisition lots supplied each sale. **Transactions** lets you edit the trade ledger. Changes are validated against later transactions before saving. See the [plan](PLAN.md) for the future Taxation page's data requirements.


Open **Dividend** on a holding or sale, then select **Sync Dividends** to save Yahoo Finance ex-date events. Networth estimates gross dividends using the shares held just before each ex-date, including positions since sold. The estimate uses the provider’s published per-share amount and does not record a cash receipt.

## Recovering portfolio records

Migration `0010_portfolio_integrity.sql` adds per-record versions and keeps full snapshots of fixed deposits, stock trades, and mutual fund transactions before every update or deletion. Snapshots are stored in the same SQLite or D1 transaction as the change. Bank balance updates already append dated snapshots.

To investigate a change, use the local SQLite database or the private D1 database console. The history table contains the original account and transaction details, so keep exports private.

```sql
SELECT id, operation, changed_at, previous_record
FROM portfolio_change_history
WHERE entity = 'deposits' AND record_id = '<deposit ID>'
ORDER BY id DESC;
```

Use the saved values to correct a live record in the app. For recovery that requires the original ID, archived deposit status, or exact same-day trade sequence, restore into a separate database first and compare the affected ledger. Reinsert or update only the intended record after validating its dependent transactions. Preserve its original ID and assign a version higher than the last saved version. Stock transactions restored outside the app must pass the stock FIFO replay check before promoting the recovered data. Keep encrypted backups separately from the live database so recovery is possible after database loss.

Mutual fund acquisitions and redemptions match by scheme and folio. Trades with a blank folio match other trades with a blank folio. If an older redemption relied on units from a different folio, the Mutual Funds page flags the affected folio and withholds summary totals until the transaction history is corrected.
