# Noor stable URL (free)

A Cloudflare Worker proxies `https://noor-qureo.<your-subdomain>.workers.dev`
to the current Cloudflare Quick Tunnel URL. The student link stays fixed even
when the tunnel URL changes — only the Worker secret needs updating.

## One-time setup

```bash
cd worker
npx wrangler login
npx wrangler secret put ORIGIN_URL
# paste: https://academics-explained-makeup-valves.trycloudflare.com
npx wrangler deploy
```

## When the tunnel URL changes

Read `data/tunnel-url.txt` in the project root, then:

```bash
cd worker
npx wrangler secret put ORIGIN_URL
# paste the new URL
```

No redeploy is required for a secret change; Workers picks it up automatically.
