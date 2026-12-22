# Silverdesk — Jewellery Showroom & Warehouse Accounting

Ye Silverdesk ka complete full-stack web application hai (React + TypeScript + Vite + Express + Supabase PostgreSQL migrations + exact BigInt decimal accounting engine + A4 portrait PDF export).

## 1. Fresh Install

```bash
npm install
npm run dev
```

Dev server port `3000` par chalega.

## 2. Isolated Local Preview (Development Only)

Jab tak Supabase env variables set nahi hote, development mode me **Connection needed** screen par **Open local preview (isolated empty book)** button dikhta hai.
- Ye sirf isolated empty memory book kholta hai (koi real account ya live data nahi).
- Production build me local preview automatically band ho jata hai (`fail closed`).
- Preview mode me kabhi bhi fake "Connected" ya "Saved to Supabase" nahi dikhaya jata.

## 3. Environment Variables (`.env`)

`.env.example` ko copy karke values set karein (kisi real secret ko Git me commit na karein):

- `SUPABASE_URL`: Apna Supabase Project URL
- `SUPABASE_PUBLISHABLE_KEY`: Apna Supabase Anon/Publishable Key
- `SUPABASE_SERVICE_ROLE_KEY`: Optional server-only key (browser me kabhi expose nahi hoti)
- `APP_URL`: Deployed URL (e.g. `https://your-app.vercel.app`)
- `ALLOW_LOCAL_PREVIEW`: Production me blank ya `false` rakhein

## 4. Supabase SQL Order & Owner Creation

1. Naya Supabase project banayein (pehle ek isolated **test** project par verify karein).
2. Supabase SQL Editor me ye files **is exact order** me run karein:
   1. `/supabase/migrations/001_silverdesk_schema.sql`
   2. `/supabase/migrations/002_silverdesk_rls.sql`
   3. `/supabase/migrations/003_silverdesk_rpc.sql`
3. Supabase Auth Dashboard se Owner user create karein (Email + strong Password, aur Authenticator app MFA enable karein).
4. `/supabase/seed_owner_template.sql` ki copy bana kar `<OWNER_AUTH_USER_UUID>`, `<OWNER_EMAIL>`, aur `<OWNER_NAME>` fill karein aur SQL Editor me run karein.
5. `silverdesk-logos` bucket private rakha gaya hai (PNG/JPEG/WebP max 1.5 MB).

## 5. Private GitHub Upload & Vercel Deployment

- Repository ko **Private** rakhein.
- Vercel import settings:
  - **Root Directory**: `.`
  - **Build Command**: `npm run build`
  - **Output Directory**: `dist`
- `/vercel.json` SPA deep links aur `/api/*` serverless routing automatically handle karta hai.
- Vercel project Environment Variables me `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, aur `APP_URL` add karein.

## 6. Device Enrolment & Recovery

- Settings → **Supabase** → **Approved devices & security** se owner 4 devices (jaise 3 computers + 1 mobile) approve kar sakta hai.
- Kisi lost device ko **Revoke** karte hi uske subsequent requests block ho jate hain.
- Recovery guide: agar owner lockout ho to Supabase Auth dashboard se password/MFA reset karein aur `approved_devices` table se lost row revoke karein.

## 7. Daily Backup & Restore

- Database backup: Supabase Dashboard daily automated backups ya operator `pg_dump` schedule use karein (`workspaces`, `transactions`, `invoice_lines`, `invoice_line_packets`, `customers`, `items`, `packet_presets`, `audit_events`).
- Logo asset backup: `silverdesk-logos` private storage bucket ko daily sync karein.
- **Restore rule**: kabhi bhi live ledger par restore test na karein. Hamesha alag isolated test project me restore karke counts, stock, references, aur ek historical invoice match karein.

## 8. Accounting Conventions (Owner Verify Before Go-Live)

- Exact BigInt integer arithmetic (milligrams `10^-3 g`, paise `10^-2 ₹`, purity `10^-3 %`).
- Deterministic commercial half-up rounding.
- Blank or zero silver rate = gram obligation (`fine silver` due in grams).
- Positive silver rate = rupee obligation (`silver amount` due in ₹, zero double-counting).
- Cash against silver (`rate cut`) updates party gram ledger & Rate cut report — **zero physical stock change**.
- Priced silver payment clears ₹ bucket directly — **no second rate cut**.
- Posted transactions immutable hain; correction sirf owner-authorised **Reverse entry** se reason ke saath hoti hai.

## 9. Testing & Verification

```bash
npm test
npm run lint
npm run build
```

- **Local automated tests** (`tests/silverdesk.test.ts`): Tests A–G (exact rounding sweep, mixed/unpriced invoices, rate cuts, chronological backdate rejection, racing last-piece sales, 4 simultaneous expenses, idempotency).
- **Live integration tests (pending until real Supabase project is attached)**: live Supabase Auth cookie refresh, RLS denial across users/workspaces, multi-device realtime sync, aur backup/restore verification.

## 10. Rollback

Vercel Dashboard → Deployments se kisi bhi pichle stable deployment par instant rollback karein. Database migrations hamesha additive rakhein aur live data par destructive SQL na chalayein.
