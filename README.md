# clinic-stock

Stock control for a clinic's medical supplies. Know what is on the shelf, what is running low and what is about to expire.

Node API with no dependencies, Turso (libSQL) database, plain HTML/CSS/JS front end built for phones first. Companion to [clinic-hub](https://github.com/saifqotoz74/clinic-hub) and [clinic-crm](https://github.com/saifqotoz74/clinic-crm).

## What it does

- Items with SKU, category, unit, unit cost and a reorder level.
- Stock is held in batches with an expiry date. Receiving the same batch again adds to it.
- Using stock takes from the batch that expires first. Expired batches are never used, and stock can never go below zero.
- Write-offs (admin, reason required) and stock counts (admin, reason required) are logged.
- Dashboard: stock value, low stock, batches expiring in 30 days, expired batches to write off.
- Full movement log, audit log, CSV export of items, batches and movements.
- Team page for the admin to add users and change roles.

## Roles

| Role | Can do |
|------|--------|
| admin | everything: items, write-offs, counts, users, audit log |
| staff | receive stock, use stock, read everything, export |
| viewer | read only, cannot export the movement log |

The first account created on a fresh database becomes admin.

## Run locally

```
node server.js          # SQLite file, http://localhost:3000
npm test                # 11 tests
```

## Deploy (free)

1. Create a Turso database, copy its URL and a read/write token.
2. Import the repo in Vercel. Set `TURSO_URL`, `TURSO_TOKEN`, `SESSION_SECRET`.
3. Open the site and create the admin account.

## Limits

- One clinic per database. No barcode scanning and no purchase orders yet.
- Expiry is by date only (a batch is usable through its expiry day, UTC).
- Sessions are signed tokens kept in the browser.
