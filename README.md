# Detonating Felines online (GitHub + Cloudflare, free plan)

One Worker serves the game and runs the rooms. There is no server address to set.

## Files
    wrangler.toml
    src/worker.js       server: rules, rooms, Nah timer
    public/index.html   the game
    public/404.html

## Setup
1. Make a GitHub repo and upload these files, keeping the folders (unzip first).
2. dash.cloudflare.com > Workers & Pages > Create > Import a repository. Pick the repo.
3. Project name: detonating-felines (must match `name` in wrangler.toml).
   Build command: empty. Deploy command: npx wrangler deploy. Deploy.
4. Open the https://detonating-felines.<your-subdomain>.workers.dev link it gives you.
5. Later pushes to GitHub redeploy automatically.

Use the workers.dev link, not GitHub Pages: the game connects to whatever site served it.

## Play
Create room > share the 3-digit code or invite link > host taps Deal cards. 2 to 5 players.
Nah: a big button appears for 5 seconds (N key on PC). Change NAH_MS in src/worker.js to adjust.

## Free plan use
- One WebSocket per player, no polling. Loading the page is a free static request.
- Durable Object limit is 100,000 requests a day; 20 incoming socket messages count as 1.
- Rooms sleep between moves (WebSocket hibernation). Idle rooms free their code after 2 hours.
- Daily limits reset at 00:00 UTC.

## Card art
"Add card art" saves pictures on that device only. To give everyone the same art, put the PNGs
in public/ (same names as before: dk1.png, ub1.png, back.png ...).
