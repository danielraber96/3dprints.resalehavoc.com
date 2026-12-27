# What you need to do by hand

The code side is done. These steps need your accounts, your DNS or your phone, so they can't be done from the code. Go roughly in this order. Tick them off as you go.

## 1. Put the site online (once)

- [ ] On the Mac, in `~/Websites/3dprints.resalehavoc.com`, run `npm run setup-tunnel` and log in to Cloudflare in the browser window it opens (pick resalehavoc.com).
- [ ] Open https://3dshop.resalehavoc.com and check it loads.
- [ ] Cloudflare → resalehavoc.com → **Caching → Configuration → Browser Cache TTL** → set to **Respect Existing Headers**. The site already tells browsers how long to keep each file; Cloudflare's default (4 hours) overrides that.
- [ ] Admin → Settings → General: **Public URL** = `https://3dshop.resalehavoc.com`. While there, fill in **Business address**, **Contact email** and **Contact phone**: they go on invoices, packing slips and emails.

## 2. Lock the admin down

- [ ] Admin → Account & users → **Two-step login** → Turn on. Scan the QR code with an authenticator app (iPhone Passwords, Google Authenticator, 1Password…), type the code, then **save the 8 recovery codes** somewhere safe. Do the same for every other admin.
- [ ] Cloudflare Access (free, adds an email PIN in front of the admin):
  1. Cloudflare dashboard → **Zero Trust** (pick the free plan if asked) → **Access → Applications → Add an application → Self-hosted**.
  2. Name: `Shop admin`. Add two public hostnames: domain `3dshop.resalehavoc.com`, path `admin`; and domain `3dshop.resalehavoc.com`, path `api/admin`.
  3. Policy: Action **Allow**, Include → **Emails** → your email address. Login method: **One-time PIN**.
  4. Save, then open https://3dshop.resalehavoc.com/admin in a private window: Cloudflare should ask for your email first.
  - Do **not** protect `/api/stripe/webhook` or the whole site, or Stripe and customers will be blocked. On the Mac, http://localhost:3000/admin skips Access.

## 3. Stripe

- [ ] Stripe dashboard → Developers → API keys → copy the **Secret key** into Admin → Settings → Payments (Stripe), turn on **Stripe enabled**, save. (Try test mode first with `sk_test_…` and card 4242 4242 4242 4242.)
- [ ] Developers → Webhooks → Add endpoint `https://3dshop.resalehavoc.com/api/stripe/webhook` with the events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`, `charge.refunded`. Copy its signing secret (`whsec_…`) into **Webhook signing secret**.
- [ ] Settings → Payments → Payment methods in Stripe: turn on **Apple Pay** and **Google Pay** (and Link if you like). Nothing changes in the shop: Stripe's own checkout page shows them to customers whose device supports them.
- [ ] Optional, sales tax by state: in Stripe, **Tax → Get started**: enter your business address, pick "Physical goods" as the default product tax code, and add a **registration** for each state where you must collect sales tax (at least your own; ask an accountant if unsure). Then turn on **Stripe calculates tax** in Admin → Settings → Payments. Costs about 0.5% per order. Place one test order to see tax appear on Stripe's page.
- [ ] When ready, switch to the live key (`sk_live_…`) and make a live webhook too (live and test webhooks are separate).

## 4. Email

- [ ] Pick an email sending service (for example Fastmail, Google Workspace, Zoho, Resend, Postmark, Brevo). Put its SMTP host, port, username and password in Admin → Settings → Email notifications, set **From address** to an address on resalehavoc.com, and press **Send test email**.
- [ ] So emails don't land in spam: the service gives you DNS records (SPF, DKIM, sometimes a return-path CNAME). Add each one in Cloudflare → resalehavoc.com → DNS → Records, exactly as given (set CNAMEs to **DNS only**, grey cloud). Add a DMARC record too if you don't have one: type TXT, name `_dmarc`, content `v=DMARC1; p=none; rua=mailto:you@yourdomain`. Use the service's "verify" button afterwards.
- [ ] Email matters for customer accounts too: welcome and password-reset emails only go out once email is set up. The same goes for cart reminder emails (Settings → Cart reminder emails): read the wording, pick the delay, and optionally make a discount code just for it (e.g. COMEBACK10 for 10% off, under Discount codes) and enter it there.
- [ ] Email list: if you plan to send news, make a free account with a newsletter service (MailerLite, Mailchimp or Buttondown) and import the CSV from Admin → Customers → Download list when you send. Use their unsubscribe handling, and remove anyone who unsubscribes there from the shop's list too.
- [ ] In Email notifications, choose which emails you want: new orders, low stock, quote requests, new reviews.

## 5. Shop details

- [ ] Each product: fill in **Weight (grams)** so shipping is priced right.
- [ ] Settings → Shipping: set **Packaging grams**, and for each delivery option **Included kg**, **Price per extra kg** and **Max kg** (0 = no limit). Check prices in the cart with a heavy and a light order.
- [ ] Make a free account at pirateship.com. Set your usual box size in Settings → Shipping (inches). To ship: Admin → Orders → **📦 Pirate Ship export**, then in Pirate Ship **Ship → Import spreadsheet** (check the column matching the first time).
- [ ] Settings → Keychains → **Weight grams** (about 8 g for a standard one; weigh a real one).
- [ ] Settings → Shop → **Low stock threshold** and stock numbers on products.
- [ ] Settings → Gift cards: check the amounts and the wording, or turn them off. Many US states require gift cards not to expire within 5 years, so leave **Valid months** at 0 unless you know your rules.
- [ ] Settings → Orders → **Invoice note** (e.g. thank you, return policy, tax ID if you have one).
- [ ] Add real photos to the galleries and real customer reviews on the home page (the sample review was removed). Product reviews will now come in through the Inbox.
- [ ] Customer accounts are on by default (Settings → Customer accounts). Add a line to your privacy policy that customers can make an account, what it stores (name, email, phone, address, orders) and that they can delete it themselves.
- [ ] Read Settings → Terms & policies and make them match how you actually work (returns, shipping times, privacy). Your saved privacy text was not changed automatically: add that you may send one cart reminder and occasional news to people who sign up, each with an unsubscribe link (new installs have this wording already).
- [ ] Settings → Pricing: check **Standard turnaround days** (it drives the "ships by" dates), **Queue pieces per extra day** (how many pieces you print in a day, roughly), and use **Closed until** when you go away.

## 6. Search and stats

- [ ] Google Search Console (search.google.com/search-console): add the property `https://3dshop.resalehavoc.com` (or the whole domain with a DNS TXT record in Cloudflare), then under **Sitemaps** submit `https://3dshop.resalehavoc.com/sitemap.xml`. Bing Webmaster Tools can import it from Google.
- [ ] Cloudflare Web Analytics (optional, no cookie banner needed): Cloudflare → Analytics & Logs → Web Analytics → Add a site → `3dshop.resalehavoc.com` → choose the **manual JS snippet** and copy the token (32 letters and numbers from `"token": "…"`) into Admin → Settings → Search engines → Cloudflare analytics token. Don't also turn on Cloudflare's automatic setup, or visits count twice.

## 7. Backups off the Mac

- [ ] **Google Drive, the reliable way** (use this if Copy to Google Drive shows *Unknown system error -11*: macOS doesn't let a background program write into Drive's own folder):
  1. In Terminal on the Mac: `mkdir ~/ShopBackups`
  2. Admin → Settings → Backups: turn **off** Copy to Google Drive, set **Extra folder** to `/Users/<your Mac user name>/ShopBackups` (in Terminal, `echo ~/ShopBackups` prints the exact path), save.
  3. Dashboard → **Back up now**. It should say ✅ Copied to /Users/…/ShopBackups.
  4. Google Drive for desktop: click its icon in the menu bar → ⚙️ → **Settings** → **My Computer** (or "Folders from your computer") → **Add folder** → choose ShopBackups → **Sync with Google Drive** → Done. It then uploads that folder and every change to it.
  5. At drive.google.com, the files appear under **Computers** → your Mac → ShopBackups (not under My Drive). To restore on a new Mac, download that folder and run `npm run restore -- "<downloaded folder>"`.
- [ ] Or **Copy to Google Drive** directly (may give error -11, see above): on the Mac, logged in as the user that runs the shop, install **Google Drive for desktop** from google.com/drive/download and sign in with your Google account. Then Admin → Settings → Backups → turn on **Copy to Google Drive** and save, and press **Back up now** on the Dashboard. It should say ✅ Copied to Google Drive (your account) › 3D Shop backups. From then on, every hour the shop copies to My Drive → "3D Shop backups": the latest orders and settings (`db-latest.json`), the daily backups, product photos and models, customers' files for orders and saved quotes, and keychain print files.
  - If the Dashboard says "operation not permitted": macOS is asking for permission. Open System Settings → Privacy & Security → Files & Folders (or Full Disk Access), and allow **node**. If node isn't listed, add it with **+**: in Terminal, `which node` shows where it is (press Cmd-Shift-G in the file picker and paste that path). Then press Back up now again.
  - Either Drive for desktop mode works ("Stream" or "Mirror" files): files are uploaded in the background either way.
  - Check once that the files show up at drive.google.com.
- [ ] **If the Mac ever dies**: on the new Mac, install the shop as at the start (README), install Google Drive for desktop and sign in, wait for the "3D Shop backups" folder to appear, stop the shop, and run, in the site folder (put your own account in the path; `ls ~/Library/CloudStorage` shows it):
  ```bash
  npm run restore -- "$HOME/Library/CloudStorage/GoogleDrive-you@gmail.com/My Drive/3D Shop backups"
  ```
  It restores the latest data and all the files, and moves anything already there aside rather than deleting it. To go back to an earlier day, add that day's file name: `npm run restore -- "<folder>" db-2026-12-20.json`. Then start the shop again.
- [ ] Optional, a second copy: turn on iCloud Drive on the Mac (System Settings → your name → iCloud → iCloud Drive) while logged in as the user that runs the shop. The shop then copies the same files to iCloud Drive → "3D Shop backups". If you only want Google Drive, turn off **Copy to iCloud Drive** in Settings → Backups. Check the Dashboard: under Backups it should say ✅ for each.
- [ ] Optional, extra safety: plug in an external drive, make a folder on it (e.g. Backup → Shop), and put its path in Settings → Backups → Extra folder (e.g. `/Volumes/Backup/Shop`). Time Machine on that drive is good too.
- [ ] Backups include your settings (also the Stripe and email keys) and customers' details and files: keep your Google and Apple accounts protected with two-step verification, and don't share the "3D Shop backups" folder with anyone.

## Keep the Mac running

- [ ] System Settings → Energy (or Battery → Options): turn on **Prevent automatic sleeping when the display is off** and **Start up automatically after a power failure**. Turn off "Put hard disks to sleep" if you see it.
- [ ] System Settings → Users & Groups: turn on automatic login for the user that runs the shop, so it starts again after a restart (the shop and the tunnel start when that user logs in).
- [ ] Optional: a small UPS battery for the Mac and the router.
- [ ] Free uptime alert: make an account at uptimerobot.com, add an HTTP(s) monitor for `https://3dshop.resalehavoc.com`, every 5 minutes, alerting your email (or phone app). You'll hear about it if the Mac or the internet goes down.

## Phone alerts and Google Shopping

- [ ] Phone alerts: install **ntfy** on your phone (App Store or Google Play). In Admin → Settings → Phone alerts, turn it on and save. In the app, tap **+**, type the topic name shown there (keep it secret, like a password), and subscribe. Press **Send test alert**. On iPhone, allow notifications for ntfy.
- [ ] Google Shopping: make a free account at merchants.google.com with your Google account. Add your business info and website (verify it: the easiest is the HTML tag method, or through Google Search Console if you use it). Then **Products → Add products → Add products from a file → Enter a link to your file**: `https://3dshop.resalehavoc.com/feeds/google.xml`, fetched daily. Set up shipping and returns in Merchant Center to match your shop (it asks). Approval takes a few days; check **Products → Diagnostics** for anything it wants fixed.

## 8. After the first update

- [ ] The auto-updater installs the new picture tool (`sharp`) on its own. Check that product pictures still show; if `data/logs` shows a sharp error, run `npm install` in the site folder by hand. If it still fails, the site keeps working with the original pictures.
- [ ] **A full test run** before real customers, with Stripe in test mode (`sk_test_…` key and a test webhook), on the public address (`https://3dshop.resalehavoc.com`) from your phone, not just the Mac:
  1. Order a product by card (4242 4242 4242 4242, any future date, any CVC). Check: you land back on the order page and it says paid; you get the phone alert and the admin email; the customer email arrives (look in spam too); the order shows in Admin → Orders and the Print queue; stock went down by one.
  2. Order a keychain and a custom upload of **two files** together, choosing "Pay later" if you have it on. Check the invoice and packing slip (buttons in the order), the files download from the Print queue, and the Pirate Ship export opens in Pirate Ship.
  3. Buy a gift card to your own email. The code should arrive by email once paid; use it on another order.
  4. Start a card order and close the Stripe page without paying. After about an hour it should be cancelled and the stock back. Cancel another unpaid one yourself in the admin: its Stripe page should then say it expired.
  5. Refund part of a paid order from the admin and check Stripe shows it.
  6. Type your email in the cart, leave, and wait for the reminder (or set the delay to 1 hour while testing).
  7. Sign up in the footer, click the confirmation email, then unsubscribe from its link.
  8. Then switch to the live key and live webhook, and delete the test orders (cancel first).

## Not built (needs an account or a decision from you)

- **Live carrier rates at checkout** (Shippo or EasyPost): needs an account and API key. Shipping is priced by weight with your own prices; labels are bought in Pirate Ship from the export.
- **Shipping zones** (different prices by state or country): tell me your zones and prices if you want them.
- **Sending newsletters from the admin**: the shop collects the list; sending goes through a newsletter service, which handles delivery and unsubscribes properly.
