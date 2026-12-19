# 3D Print Shop

A storefront for custom 3D prints, plus instant quotes for customers' own models.

- **Shop:** products with photos, colors, stock, categories, search and sorting.
- **Instant quote:** customers upload an STL, OBJ or 3MF file. They can rotate and zoom an interactive 3D preview and get a price right away. The price is based on material, color, infill, layer height, finish, quantity, supports and rush.
- **Cart and checkout:** store items and custom prints go in one order. The server recomputes every price, so a customer can't change one in their browser.
- **Admin** (`/admin`): requires your own login. It has orders (status, private notes, model downloads), products, uploaded files, your account, and a settings page with every option: branding and colors, pricing formula, printer, materials, infill, layer heights, finishes, shipping, tax, checkout, email notifications, security, SEO, social links and policies. Settings can be backed up and restored.

## Run it on your Mac

You need Node.js 18 or newer (`brew install node`, or the installer from nodejs.org).

```bash
cd ~/Websites
git clone <this repository's URL> 3d-print-shop
cd 3d-print-shop
npm install
npm start
```

Open http://localhost:3000. Then go to http://localhost:3000/admin **on the same Mac** to create your admin account. The first account can only be created from the computer the site runs on. You can also create it from the terminal:

```bash
npm run create-admin
```

Run the same command later to reset a forgotten password. Restart the site afterwards.

## Where things are stored

Everything the site saves goes in the `data/` folder, which is not committed to git:

- `data/db.json`: settings, products, orders, admin login (the password is hashed)
- `data/uploads/`: customers' model files
- `data/media/`: product photos

Back up `data/` to keep your shop. The admin **Settings → Download backup** button exports settings, products and orders as one JSON file.

## How a quote is priced

1. The server measures the model's volume, surface area and size.
2. Plastic used = outer shell (surface area × wall thickness) + the inside × infill %, plus waste and, if the customer asks for supports, the support surcharge.
3. Weight = plastic × the material's density. Material cost = weight × price per kg.
4. Print time = plastic ÷ flow rate × the layer height's time multiplier ÷ the material's speed multiplier, plus travel overhead and per-part setup time. Machine cost = hours × hourly rate.
5. Price per part = (material + machine) × (1 + markup), plus finish cost, but never below the minimum per part.
6. Line total = parts × quantity, less any quantity discount, plus the setup fee, times the rush multiplier if the customer chose rush.
7. The order adds shipping (free over your threshold), tax, and a top-up to the minimum order total if needed.

You can change every number in this list under **Settings**. Compare a few quotes with your slicer's estimates and tune the flow rate and overhead until they match.

## Options for running it

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `HOST` | `0.0.0.0` | Address to listen on |
| `DATA_DIR` | `./data` | Where data is stored |
| `COOKIE_SECURE` | off | Set to `1` when the site is served over HTTPS |
| `TRUST_PROXY` | off | Set to `1` when behind a reverse proxy such as Cloudflare Tunnel or nginx, so login limits see real visitor addresses |

## Not included yet

- **Online payment.** Orders are placed without payment, and the customer sees your payment instructions (Settings → Checkout). Stripe Checkout could be added later.
- **HTTPS and a public address.** To put the site online from your Mac, run it behind something like Cloudflare Tunnel, and set `COOKIE_SECURE=1` and `TRUST_PROXY=1`.

## Development

```bash
npm run dev   # restarts when files change
npm test      # model measuring and pricing tests
```
