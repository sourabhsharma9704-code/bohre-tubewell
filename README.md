# बोहरे ट्यूबवेल (Bohre Tubewell) — Production Full-Stack App

A mobile-first, bilingual (Hindi / English) tubewell accounting web application with:
- **Farmer Read-Only Portal**: Farmers log in with their mobile number to view their hours, total billed, payments, and net due.
- **Admin Portal**: First-time password creation (stored hashed with `scrypt` in SQLite), add/edit/delete farmers (default address `बगुली (Baguli)`), manual hourly billing (`₹70` / `₹80` / custom), 12-hour `AM/PM` or `Hours & Minutes` entry, WhatsApp service broadcast & individual reminders, and CSV export.

## Run Locally
```bash
npm install
npm start
```
Open `http://localhost:3000`.

## Deploy to `bohretubewell.com`
1. **Register Domain**: Buy `bohretubewell.com` (Cloudflare Registrar, Namecheap, or GoDaddy).
2. **Deploy Backend + Frontend**:
   - Push this folder to GitHub and deploy as a **Node.js Web Service** on **Render** or **Railway** (attach a persistent disk/volume at `/data` and set `DB_PATH=/data/bohre_tubewell.db`), OR run on a VPS with PM2 (`pm2 start server.js --name bohre-tubewell`).
   - Start command: `npm start`
3. **Connect Custom Domain**:
   - In your host's Custom Domains settings, add `bohretubewell.com` and `www.bohretubewell.com`.
   - Update the `A` / `CNAME` DNS records at your domain registrar to point to your host; HTTPS/SSL will activate automatically.

## Backend API Endpoints
- `GET /api/admin/status` — Check if admin password is set
- `POST /api/admin/setup` — Create initial admin username & password
- `POST /api/login` — Admin login (returns Bearer token)
- `POST /api/admin/change-password` — Update admin password
- `GET /api/farmer-portal/:phone` — Read-only farmer Khata lookup by mobile number
- `GET /api/state` — Fetch all farmers & ledger entries (Admin)
- `POST /api/farmers` / `PUT /api/farmers/:id` / `DELETE /api/farmers/:id` — Manage farmers (Admin)
- `POST /api/entries` / `DELETE /api/entries/:id` — Manage water & payment entries (Admin)
- `GET /api/export/csv` — Download CSV register from SQLite (Admin)
