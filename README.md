# 3D Print Shop

A storefront for custom 3D prints, plus instant quotes for customers' own models.

**Setting it up?** See [MANUAL-SETUP.md](MANUAL-SETUP.md) for the steps that need your accounts (Cloudflare, Stripe, email, Google).

- **Shop:** products with photos, colors, stock, categories, search and sorting. A product can also have a 3D model. Customers can turn it around in a 3D view, but the file itself is never sent to them (see below).
- **Instant quote:** customers upload an STL, OBJ or 3MF file. They can rotate and zoom an interactive 3D preview and get a price right away. The price is based on material, color, infill, layer height, finish, quantity, supports and rush.
- **Cart and checkout:** store items, keychains and custom prints go in one order. The server recomputes every price, so a customer can't change one in their browser. Customers pay by card through Stripe, or choose to pay later if you allow it. Discount codes work at checkout.
- **Order tracking:** each order has a private page (linked in the customer's emails) with its status, history, tracking number and a Pay button if it isn't paid yet. No account needed.
- **Customer accounts:** optional; order history, saved address and faster checkout. Guest checkout still works.
- **Gift cards, reviews and quote requests:** gift cards emailed with a code, product reviews from real customers, and "ask us for a quote" requests in an admin inbox.
- **Emails:** a confirmation to the customer and a notice to you for each order, and an email to the customer when the status changes.
- **Admin** (`/admin`): requires your own login. It has a sales dashboard with CSV export and backups, orders (status, tracking, payments and refunds, private notes, model downloads, invoices and packing slips), a print queue, an inbox, products, gift cards, uploaded files, admin users, and a settings page with every option: branding and colors, pricing formula, printer, materials, infill, layer heights, finishes, shipping, tax, checkout, email notifications, security, SEO, social links and policies. Settings can be backed up and restored.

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

## Gift cards, reviews, quote requests and the print queue

- **Gift cards** (Shop menu → Gift cards, page `/gift-card`): customers pick an amount, add a name, email and message, and pay like any other item. Nothing is shipped. Once the order is paid, a code like `ABCD-EFGH-2345` is made and emailed to the recipient (or to the buyer if they left the email empty), and it also shows on the buyer's order page. Codes are typed in the cart and pay for anything, shipping and tax included; what is left stays on the card. If an order paid partly by gift card is cancelled or never paid, the amount goes back on the card. **Admin → Gift cards** lists every card, makes new ones (for giveaways or to make up for a problem), sets a balance, emails a card again or turns one off. Amounts, the custom amount range and expiry are in Settings → Gift cards.
- **Product reviews**: when an order reaches Ready, Shipped or Completed (Settings → Shop), the customer's order page asks "How did we do?". Reviews wait in **Admin → Inbox** until you approve them, and you can post a public reply. Approved reviews and the star rating show on the product page.
- **Quote requests**: on the quote page, "Ask us for a quote" sends you a message with the uploaded file attached (and its instant price), for jobs that don't fit the instant quote. They arrive in **Admin → Inbox** and by email; reply by email from there. The file is kept until you delete the request.
- **Print queue** (Admin → Print queue): everything that still has to be printed, oldest first, with the filament needed by material and color, print time, files to download and a tick box per item.
- **Invoices and packing slips**: buttons in each order open a printable page (Print → Save as PDF to email it). Your business address and contact details from Settings → General appear at the top.
- **Low-stock emails**: when a product's stock drops to the level in Settings → Shop, you get an email.

## Ship-by dates, reminders, the email list, photo reviews and sales tax

- **Ship-by dates**: products, quotes, the keychain designer, the cart and the order confirmation show "Order today, ships by Tue, Jan 6" instead of a number of days. It counts working days from the turnaround in Settings → Pricing, and adds a day for every few pieces waiting in the print queue (**Queue pieces per extra day**, 6 by default; rush prints skip the queue). Going away? Set **Closed until** to the day you're back. Each order keeps the date it was promised, shown in the order and the Print queue.
- **Cart reminders** (Settings → Cart reminder emails): when someone types their email in the cart and doesn't finish, they get one email a day later (you choose how long) listing their cart, with a button that puts it back. You can include a discount code. Ordering, or clicking unsubscribe, stops it. Needs email set up. Admin → Customers shows how many were sent, how many came back and how many ordered.
- **Email list** (Settings → Email sign-up): a sign-up box at the bottom of every page and an unticked box in the cart. The list is under Admin → Customers, with a CSV download to import into a newsletter service (Mailchimp, MailerLite, Buttondown and so on). Every marketing email has an unsubscribe link, and one unsubscribe stops reminders and news alike.
- **Photo reviews**: customers can add a photo to their review. It's resized, turned into WebP and stripped of camera details (such as GPS location). It shows only once you approve the review, and you can remove just the photo in the Inbox. Turn photos off in Settings → Shop.
- **Sales tax by address** (Settings → Payments → **Stripe calculates tax**): Stripe Tax works out the tax for each customer's shipping address (or billing address for pickup and gift cards) on its payment page, and the order is updated with it once paid. The cart shows "Tax: calculated at payment". Pay-later orders keep the flat rate from Settings → Pricing. Stripe charges about 0.5% per order for this, and it must be set up in Stripe first (see MANUAL-SETUP.md).

## Shipping by weight

Each delivery option has a base price that covers up to **Included kg**, then **Price per extra kg** for every started kilo above that, and an optional **Max kg** (an envelope option can stop at 0.5 kg, for example). The parcel weight is the products' weights (set on each product), the keychains' weight and the estimated weight of custom prints, plus **Packaging grams**. The cart updates the prices as the cart changes. Options saved before this change keep their flat price until you fill in the new fields.

## Customer accounts

Customers can check out as guests, as before, or make an account (the **👤 Account** link, or a "Create an account" box in the cart). An account shows all their orders with links to each order's page, and keeps their name, phone and address so checkout fills itself in.

- A guest's order page offers "Create an account" (password only; the email is the order's) and adds that order to it.
- Earlier guest orders with the same email join the account only after the customer clicks the confirmation link in the welcome email, so nobody can see someone else's orders by typing their email.
- Forgotten passwords are reset by an emailed link (works for 2 hours). Changing or resetting a password logs out other devices.
- Customers can change their details, email and password, or delete the account (their orders stay in your records).
- **Admin → Customers** lists accounts with order counts and amounts spent; each order shows whether it belongs to an account. Turn accounts off in Settings → Customer accounts.
- Welcome, confirmation and reset emails need email set up (Settings → Email notifications). Without it, accounts still work, but customers can't reset a forgotten password by themselves.

## Shipping labels with Pirate Ship

Checkout asks for the address in parts (street, apartment, city, state, ZIP, country), so it can go straight to a label service.

- **Admin → Orders → 📦 Pirate Ship export** downloads every paid order that still has to ship and hasn't been exported yet. Each order also has its own **📦 Pirate Ship** button (✓ once exported).
- In Pirate Ship: **Ship → Import spreadsheet**, upload the file. The first time, check that it matched the columns (Address, City, State, Zipcode, Pounds, Ounces…); Pirate Ship remembers it.
- Weight is the products' weights plus packaging, the same as the shipping price. Set your usual box size in Settings → Shipping (Box length/width/height, inches) to fill in the dimensions; USPS cubic prices need them.
- The order number goes on the label (Rubber Stamp 1), with a short item list (Rubber Stamp 2).
- Older orders, from before the address was split up, are split automatically where they end in "City, ST 12345"; any that can't be are flagged when you export, and Pirate Ship asks you to fix them.
- After buying labels, type the tracking numbers into the orders (or use Pirate Ship's own tracking emails).

## Running the shop day to day

- **Several orders at once**: tick orders in Admin → Orders (or the box at the top for all shown) and change their status together, with or without the status email.
- **Tracking from Pirate Ship**: after buying labels, export your shipments from Pirate Ship as a spreadsheet and use **📥 Import tracking** in Admin → Orders. Rows are matched to orders by the order number (on the label as Rubber Stamp 1) or by name and ZIP; you check the list, then save. Orders are marked Shipped and customers get the email with the tracking link.
- **Buy again**: customers with an account can put a past order back in their cart from the account page (at today's prices). Custom prints work while their file is still kept.
- **Old model files**: customers' files are deleted 90 days after their order is Shipped, Completed or Cancelled (Settings → Quoting → Delete order files after days; 0 keeps them).
- **Backups off the Mac**: the daily backup and the product photos are also copied to iCloud Drive (folder "3D Shop backups") when iCloud Drive is on, and optionally to another folder such as an external drive (Settings → Backups). The Dashboard shows whether the last copy worked.

## Several files in one quote, phone alerts and Google Shopping

- **Several files at once**: on the quote page customers can choose or drop up to 20 files. Each part gets its own options and price, a list shows them all with a combined total, and **Add all to cart** puts every part in the cart. **Use these options for every part** copies the material, color and so on to the others (each keeps its own quantity). One file works as before.
- **Phone alerts** (Settings → Phone alerts): a notification on your phone for new orders, quote requests, reviews and low stock, through the free ntfy app. Alerts say only the order number, amount and what was ordered, never names or addresses. Tapping one opens the admin.
- **Google Shopping** (Settings → Google Shopping): the shop publishes its products at `/feeds/google.xml` for free listings in Google's Shopping tab, and each product page carries the matching product data (price, stock, rating) for search results. Inactive products are left out.

## Security

- **Two-step login**: Admin → Account & users → Two-step login. Scan the QR code with an authenticator app, then save the 8 recovery codes it shows. After that, logging in needs your password and a 6-digit code. Another admin can turn it off for someone who lost their phone; on the Mac, `npm run create-admin` resetting a password also turns it off.
- Changes to the admin are only accepted from the site's own pages (a second layer on top of the login cookie), and pages send a Content-Security-Policy and, over HTTPS, HSTS.
- The Content-Security-Policy lets browsers run only the site's own script files and the exact inline scripts in its page files (listed by their SHA-256 hash, worked out when the server starts). A script slipped into a page any other way is refused. If you edit a page's script by hand, nothing else is needed: the list updates itself.
- Clicking "Pay now" twice (or in two tabs) makes one Stripe payment page. If an order is ever paid twice anyway, the order history, a phone alert and an admin email say so, so the extra payment can be refunded in Stripe.
- Color settings only accept color codes like `#e0562b`.
- Put Cloudflare Access in front of `/admin` for one more lock (see MANUAL-SETUP.md).
- Logging out ends that session for good, even if someone copied its cookie; turning two-step login on or off logs out your other devices.
- Footer sign-ups get a confirmation email first (when email is set up), so nobody can sign up someone else, and only that confirmation undoes an earlier unsubscribe.
- Limits per connection on quote uploads, cart reminder addresses and different discount codes tried, so they can't be abused or guessed.
- A cancelled order's stock, gift card amount and open Stripe page are all released, exactly once; an order paid after cancelling takes them back. Gift cards bought in a cancelled or fully refunded order stop working. Unpaid orders must be cancelled before they can be deleted.

## Speed

Pictures are served as resized WebP copies that fit the space they fill (and sharper ones for Retina screens), cached by browsers and Cloudflare for a year. If the picture tool (`sharp`) can't be installed, the original pictures are used. Optional: Cloudflare Web Analytics (Settings → Search engines) for visitor numbers without cookies.

Text files (pages, scripts and the 3D library) are compressed before sending. The 3D library loads in the background, so the quote and keychain pages show their text right away. The 3D views only redraw when something moves, and the home page shape pauses when it's scrolled out of view. Pages stay hidden for a moment while they fill in their text, so nothing jumps around as they load. Lighthouse (in Chrome: right-click → Inspect → Lighthouse) scores 100 for accessibility, best practices and SEO on every page, and 95–100 for speed on most. The home page and keychain designer score lower for speed because of their 3D. Turning off the hero 3D shape in Settings → Home page raises the home page score.

## Where things are stored

Everything the site saves goes in the `data/` folder, which is not committed to git:

- `data/db.json`: settings, products, orders, admin users (passwords are hashed)
- `data/uploads/`: customers' model files
- `data/media/`: product photos (resized when uploaded so none is wider than 2400 px)
- `data/media-sizes/`: smaller WebP copies of the photos, made the first time a page asks for them. Safe to delete; they are made again.

- `data/backups/`: a copy of `db.json` made every day, kept for 30 days (Settings → Backups). The **Dashboard** lists them, with a download link and a **Back up now** button.

- `data/product-models/`: 3D models for the product pages; `data/keychains/`: generated keychain STL files per order.

The shop runs from this folder on the Mac's own disk, which is fast and can't be half-synced. Every hour it copies everything to **Google Drive** (through the Google Drive for desktop app), iCloud Drive and/or an extra folder, as chosen in Settings → Backups: `db-latest.json` (the current data), the daily backups, photos, models, customers' files that belong to orders, saved quotes or quote requests, and keychain files. Customers' files deleted here are deleted from the copy too. `npm run restore -- "<copy folder>"` rebuilds `data/` from such a copy, for example on a new Mac (see MANUAL-SETUP.md). The admin **Settings → Download backup** button exports settings, products and orders as one JSON file.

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
