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

## Cloudflare phase

[PLAN.md](PLAN.md) covers the planned Workers, Static Assets, D1, and Cloudflare Access deployment. The project includes the D1 migration and a Worker with Cloudflare Access token validation. Local data remains on this machine until a deliberate migration.
