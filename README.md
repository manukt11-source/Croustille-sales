# Croustille

Croustille is a local-first daily sales and shop balance tracker. It includes sales and expense entries, cash and bank balances, reconciliation, CSV exports, and backup/restore tools. Supabase can be configured as an optional cloud backend.

## Run locally on Windows

1. Double-click `Start-Croustille.bat`.
2. Open <http://127.0.0.1:8765/> if the browser does not open automatically.
3. Keep the server window open while using the app. Close it to stop the server.

You can also start the server from PowerShell in this folder:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\server.ps1
```

## Install as a PWA

Open Croustille in a supported browser and choose **Install app** or **Add to Home Screen**. The app shell can open from cache while offline; Supabase sign-in and accounting data still require an internet connection and are never cached by the service worker.

## Supabase (optional)

Run `supabase/schema.sql` in the Supabase SQL editor, then enter the project URL and anon/publishable key in the app's Supabase Setup screen or in `supabase-config.js`.

## Local data

The server stores account and transaction data in `data/`. That folder is intentionally excluded from Git so credentials, business records, and backups are not published with the source code.
