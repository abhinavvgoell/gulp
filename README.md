# GULP

Two parts: `public/` is the game (static, goes on Vercel) and `server/` is the tiny multiplayer relay (goes on Render).
Solo mode with bots works with only the Vercel part.

## 1. Put the game on Vercel (free)
1. Push this folder to a GitHub repo.
2. vercel.com > Add New > Project > import the repo.
3. Framework Preset: Other. Output Directory: `public`. Deploy.

## 2. Put the multiplayer server on Render (free)
1. render.com > New > Web Service > same repo.
2. Root Directory: `server`. Build: `npm install`. Start: `npm start`. Instance type: Free.
3. Copy the URL, change https:// to wss://. Paste it in the game's Settings > Server
   (or set SERVER_URL near the top of public/index.html so everyone gets it).
Free Render servers sleep when idle, so the first connection can take up to a minute.

## 3. Custom domain (optional)
Vercel project > Settings > Domains > add your .dev domain and follow the DNS instructions.
