# 3D Print Shop

A storefront for custom 3D prints, plus instant quotes for customers' own models.

- **Shop:** products with photos, colors, stock, categories, search and sorting. A product can also have a 3D model. Customers can turn it around in a 3D view, but the file itself is never sent to them (see below).
- **Instant quote:** customers upload an STL, OBJ or 3MF file. They can rotate and zoom an interactive 3D preview and get a price right away. The price is based on material, color, infill, layer height, finish, quantity, supports and rush.
- **Cart and checkout:** store items, keychains and custom prints go in one order. The server recomputes every price, so a customer can't change one in their browser. Customers pay by card through Stripe, or choose to pay later if you allow it. Discount codes work at checkout.
- **Order tracking:** each order has a private page (linked in the customer's emails) with its status, history, tracking number and a Pay button if it isn't paid yet. No account needed.
- **Emails:** a confirmation to the customer and a notice to you for each order, and an email to the customer when the status changes.
- **Admin** (`/admin`): requires your own login. It has a sales dashboard with CSV export and backups, orders (status, tracking, payments and refunds, private notes, model downloads), products, uploaded files, admin users, and a settings page with every option: branding and colors, pricing formula, printer, materials, infill, layer heights, finishes, shipping, tax, checkout, email notifications, security, SEO, social links and policies. Settings can be backed up and restored.

## Run it on your Mac

You need Node.js 18 or newer (`brew install node`, or the installer from nodejs.org).

```bash
cd ~/Websites
git clone <this repository's URL> 3d-print-shop
cd 3d-print-shop
npm install
npm start
```

Open http://localhost:3000, then go to `/admin` to create your first admin account:

- **On the Mac running the site:** open http://localhost:3000/admin. No code is needed.
- **From another device on your network:** open `http://<the Mac's IP>:3000/admin` and enter the **setup code** shown in the Terminal window where the site is running.

To add more admin users later, go to **Admin → Account & users**. From there you can also set a new password for another user, or remove one.

If you're locked out completely, run this on the computer running the site. It adds a user, or sets a new password if you type an existing username. Then restart the site.

```bash
npm run create-admin
```

## Keep it running and up to date automatically (macOS)

Run this once in the site's folder. If the site is already running with `npm start`, press Ctrl+C there first.

```bash
npm run install-service
```

After that, the site:

- runs in the background, so you can close Terminal
- starts again by itself when you log in to the Mac
- restarts if it crashes
- checks GitHub every 2 minutes, and when there's a new version, downloads it and restarts. If the new version fails to start, it goes back to the last working one.

To see what it's doing, or to remove it:

```bash
tail -f data/logs/site.log
```
```bash
npm run uninstall-service
```

The automatic updates use the GitHub login you used for `git clone`. If they stop, the log says why.

## Product 3D models

When you add a 3D model to a product (Admin → Products), the original file is stored privately in `data/product-models/` and only admins can download it. Customers get a view-only copy made for the 3D view:

- the shape rounded to a fine grid, in a format no slicer opens
- scrambled with a new key every time it's loaded
- only through a link that expires after 15 minutes

This stops people from simply downloading your files. It can't stop a determined, technical person from capturing what their own browser draws; no website can.

## Custom keychains

The **Keychains** page (`/keychain`) lets customers type a name or word and see
the keychain in 3D as they type. They pick a font, a shape (Outline, Tag or Pill)
and colors for the base and the raised letters, plus a size. Sizes are overall
keychain sizes, ring included: Small 45 × 15 mm, Medium 60 × 20 mm and Large
75 × 25 mm to start, the common range for keychains. The letters scale to fit the
size, so short names get big letters. Tag and Pill keychains are always exactly
the chosen size; Outline keychains follow the letters and fit inside it. Text that
would make letters smaller than the minimum letter height (5 mm) is refused with
a message suggesting a bigger size. Customers can also set their own length if
custom sizes are allowed; the height keeps the default size's proportions.

Keychains appear in the site menu under Shop, and as the first card in the shop. Everything is set under
**Settings → Keychains**: price, letters included, the two-color fee, colors,
fonts, shapes, the sizes (length, height, extra price, which is the default),
minimum letter height, custom length limits and price per extra mm, thickness and
border, max characters and blocked words.

Each keychain in an order has **Download 3MF** (base and letters as two parts,
so you can give each part its own filament in the slicer) and separate **Base STL**
and **Letters STL** downloads. Files are made when you download them, using the
sizes in place when the order was placed. The browser preview and the server use
the same code (`public/js/keychain-model.js`), so what the customer sees is what
gets printed. Fonts come from Fontsource (SIL Open Font License).

## Put it online at https://3dshop.resalehavoc.com

The site reaches the internet through a Cloudflare Tunnel: nothing is opened on your router, and Cloudflare provides the HTTPS certificate. You need the resalehavoc.com domain in a free Cloudflare account (its nameservers pointing to Cloudflare).

On the Mac, in the site's folder (with the site already installed as a service):

```bash
npm run setup-tunnel
```

It installs `cloudflared` with Homebrew, opens your browser once to log in to Cloudflare (choose resalehavoc.com), creates a tunnel named `3dshop`, points 3dshop.resalehavoc.com at it, and keeps it running in the background, also after a restart. Its log is `data/logs/tunnel.log`. To take the site off the internet again, run `npm run remove-tunnel`.

Then, in **Admin → Settings → General**, check that **Public URL** is `https://3dshop.resalehavoc.com`. Links in emails, the payment pages, the sitemap and link previews use it.

Notes:

- Admin logins work through the tunnel too. Use a strong password. On the Mac itself, http://localhost:3000/admin still works without the setup code.
- Visits through the tunnel never count as "this computer", even though they arrive from it.

## Card payments with Stripe

Customers pay on Stripe's own checkout page (cards, Apple Pay, Google Pay and more, depending on what you turn on in Stripe). Card numbers never reach your site.

1. Create a Stripe account at stripe.com and finish its sign-up so you can receive payouts.
2. In the Stripe dashboard, go to **Developers → API keys** and copy the **Secret key** (`sk_live_…`). To try things out first, switch Stripe to **Test mode** and use the test key (`sk_test_…`) and the test card 4242 4242 4242 4242.
3. In **Admin → Settings → Payments (Stripe)**, paste the key, turn on **Stripe enabled** and save.
4. In Stripe, go to **Developers → Webhooks → Add endpoint**:
   - Endpoint URL: `https://3dshop.resalehavoc.com/api/stripe/webhook`
   - Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`, `charge.refunded`
   - Copy its **Signing secret** (`whsec_…`) into **Webhook signing secret** in the same settings section, and save.

How it works:

- A card order is saved as **Awaiting payment** and the customer goes to Stripe. When they pay, it becomes your default status (New) and the emails go out. If they close the payment page, their order page has a **Pay** button.
- Unpaid orders are cancelled after the time set in **Unpaid order expiry minutes** (60 by default), and their stock goes back.
- **Allow pay later** lets customers order now and pay another way (shown with your payment instructions). Mark those orders as paid in the order screen.
- Refund from the order screen, in full or in part. Refunds made in the Stripe dashboard show up in the order too (through the webhook).
- Keys are stored in `data/db.json` on the Mac, never in GitHub.

## Discount codes, emails and tracking

- **Discount codes** (Settings → Discount codes): percent or amount off, with optional start and end dates (on the Mac's clock), a minimum order and a maximum number of uses. Customers type the code in the cart.
- **Emails** (Settings → Email notifications): fill in your email provider's SMTP details and send a test. The customer gets an order confirmation with a "Track your order" button, and an email when the order moves to one of the statuses you pick (Printing, Shipped and so on). Each order's screen has a checkbox to skip the email for one change.
- **Tracking**: in an order, pick the carrier and type the tracking number. The customer's order page and the "Shipped" email link straight to the carrier's tracking page. Carriers and their tracking links are in Settings → Orders.

## Where things are stored

Everything the site saves goes in the `data/` folder, which is not committed to git:

- `data/db.json`: settings, products, orders, admin users (passwords are hashed)
- `data/uploads/`: customers' model files
- `data/media/`: product photos

- `data/backups/`: a copy of `db.json` made every day, kept for 30 days (Settings → Backups). The **Dashboard** lists them, with a download link and a **Back up now** button.

The daily copies stay on the same Mac, so also copy `data/` somewhere else now and then (Time Machine does this). The admin **Settings → Download backup** button exports settings, products and orders as one JSON file.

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
| `COOKIE_SECURE` | off | Login cookies are already marked secure for HTTPS visits. Set to `1` to require HTTPS for every admin login (logins over plain http on your network then stop working) |
| `TRUST_PROXY` | `loopback` | Which proxies to trust for the visitor's address and https. A proxy on the same Mac (like Cloudflare Tunnel) is trusted already; change it only for a proxy on another machine |

## Development

```bash
npm run dev   # restarts when files change
npm test      # measuring, pricing, keychains, and the order/payment flow (with a fake Stripe)
```
