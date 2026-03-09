# Deployment — Mini App on Vercel and Telegram

This guide covers deploying the Telegram Mini App to Vercel, registering its URL with Bot Father, and (optionally) testing in Telegram via a local HTTPS tunnel.

---

## 1. Deploy Mini App on Vercel

### 1.1 Connect the repository

1. Sign in at [vercel.com](https://vercel.com) (GitHub/GitLab/Bitbucket).
2. Click **Add New…** → **Project** and import your repository.
3. If the repo is a monorepo, Vercel will prompt for **Root Directory**. Set it to **`apps/web`** (the Next.js Mini App only).

### 1.2 Project settings

- **Framework Preset:** Next.js (auto-detected when root is `apps/web`).
- **Build Command:** leave default (`next build`).
- **Output Directory:** leave default (Next.js handles this).
- **Install Command:** leave default (`npm install`). Vercel runs this from `apps/web`; dependencies are in `apps/web/package.json`.

### 1.3 Environment variable

Add one variable so the Mini App talks to your API:

| Name | Value | Notes |
|------|--------|--------|
| `NEXT_PUBLIC_API_URL` | Your API base URL | e.g. `https://api.yourdomain.com` or your backend’s public URL. No trailing slash. |

- For **production:** set this to your deployed API URL (e.g. the host where API, workers, DB and Redis run).
- For **preview deployments:** you can leave it unset to fall back to `http://localhost:3001`, or set a staging API URL.

Save and trigger a redeploy so the variable is applied.

### 1.4 Deploy

- Push to the connected branch; Vercel will build and deploy.
- Your Mini App URL will be like: `https://your-project.vercel.app` (or your custom domain if configured).

---

## 2. Set Mini App URL in Bot Father

Telegram needs a **HTTPS** URL for the Mini App. Use the Vercel URL from step 1.

1. Open [@BotFather](https://t.me/BotFather) in Telegram.
2. Send `/mybots` and select your bot.
3. Open **Bot Settings** → **Menu Button** (or **Configure** if you’re setting the menu for the first time).
4. Choose **Configure menu button**.
5. Set **Menu button URL** to your Mini App URL, e.g.  
   `https://your-project.vercel.app`
6. Optionally set **Menu button text** (e.g. “Open App”).

Users can then open the Mini App from the bot’s menu button. You can also use the same URL in inline buttons or links (e.g. `https://t.me/YourBot/app` or as a direct link to the URL).

---

## 3. Optional: Local tunnel to test in Telegram

To test the Mini App **locally** inside Telegram (which requires HTTPS), expose your dev server with a tunnel. Two common options:

### Option A — ngrok

1. Install [ngrok](https://ngrok.com/download) and sign up (free tier is enough).
2. Start the Mini App locally from repo root:
   ```bash
   npm run dev:web
   ```
   (Runs on port 3000 by default.)
3. In another terminal, run:
   ```bash
   ngrok http 3000
   ```
4. Copy the **HTTPS** URL ngrok shows (e.g. `https://abc123.ngrok.io`).
5. In Bot Father, set the **Menu button URL** to this ngrok URL (see step 2 above).
6. Open the bot in Telegram and use the menu button; the Mini App will load from your local dev server.

**Note:** The free ngrok URL changes each time you restart ngrok. Update the URL in Bot Father after each restart, or use a reserved domain on a paid plan.

### Option B — Cloudflare Tunnel (cloudflared)

1. Install [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-apps/install-and-setup/installation/) (Cloudflare Tunnel).
2. Start the Mini App locally:
   ```bash
   npm run dev:web
   ```
3. In another terminal, run:
   ```bash
   cloudflared tunnel --url http://localhost:3000
   ```
4. Copy the **HTTPS** URL shown (e.g. `https://random-name.trycloudflare.com`).
5. In Bot Father, set the **Menu button URL** to this URL.
6. Open the bot and test the Mini App.

**Note:** The trycloudflare.com URL also changes when you restart the tunnel. For a stable URL, use a named tunnel and a custom hostname in Cloudflare Zero Trust.

### API URL when using a tunnel

- The Mini App runs in the browser and calls `NEXT_PUBLIC_API_URL`.
- If you tunnel **only** the Mini App (port 3000), your API is still on `http://localhost:3001`. Set `NEXT_PUBLIC_API_URL` to your **local** API only if the Telegram WebView can reach it (usually it cannot). So for real device testing:
  - Either expose the API as well (e.g. second tunnel for port 3001) and set `NEXT_PUBLIC_API_URL` to that public URL in your local `.env.local` for `apps/web`, or
  - Run the Mini App in a browser on the same machine and keep `NEXT_PUBLIC_API_URL=http://localhost:3001` for local testing without Telegram.

---

## Summary

| Step | Action |
|------|--------|
| 1 | Deploy Mini App: Vercel, Root Directory = `apps/web`, set `NEXT_PUBLIC_API_URL`. |
| 2 | Bot Father → your bot → Menu Button URL = your Vercel (or tunnel) HTTPS URL. |
| 3 | (Optional) Use ngrok or Cloudflare Tunnel to test the app from Telegram against your local dev server. |

After deployment, your production setup is: **Mini App on Vercel** + **API/workers/DB/Redis** on your own host; the Mini App uses `NEXT_PUBLIC_API_URL` to call the API.
