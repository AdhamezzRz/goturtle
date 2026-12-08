# GoTurtle — roadmap & items waiting on external accounts

Everything below is **already designed into the code** (adapters, settings, env vars, UI hooks) and only waits for an account, credentials or a business decision. Switching each on is configuration, not a rebuild.

## Needs provider accounts / credentials
| Item | What to get | Where it plugs in |
|---|---|---|
| WhatsApp messages, receipts & the WhatsApp assistant (confirmations, attempt verification, location requests, returns, "where is my order") | Meta WhatsApp Cloud API: phone number ID, permanent token, app secret, verify token, approved templates (named `<prefix><template>` in Arabic and English) | `WHATSAPP_PROVIDER=whatsapp_cloud`, `WHATSAPP_CLOUD_*`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`; webhook `/api/v1/integrations/whatsapp/webhook`. Test the assistant meanwhile in Ops → WhatsApp assistant |
| SMS (OTP, fallback messages) | SMS Misr / Victory Link / Twilio account + sender ID approved by NTRA | `SMS_PROVIDER` + provider env vars |
| Masked calling (hero ↔ customer through a proxy number, call logs from the network) | Twilio Proxy (or an Egyptian VoIP provider with an API) | `TWILIO_*` env vars, call status webhook |
| Online payments, refunds & reconciliation | Paymob merchant account: live secret & public keys, HMAC secret, integration IDs | `PAYMENT_PROVIDER=paymob`, `PAYMOB_*`; Settings → Money → gateway mode **live**; callback `/api/v1/payments/paymob/callback`. Ops → Finance → Card payments shows every go-live check |
| Instant brand payouts and instant hero cash-outs by API | InstaPay / bank disbursement API or a wallet payouts contract (Vodafone Cash, Paymob payouts) | cash-out provider adapter (today: bank files + "mark paid" with reference, and a console sandbox) |
| ETA e-invoicing | ETA portal registration, API client ID/secret, a signing service for the company's USB token / HSM, the real issuer tax ID, activity code, branch and EGS/GS1 item codes; brands' tax registration numbers | `ETA_ADAPTER=eta`, `ETA_ENV`, `ETA_CLIENT_*`, `ETA_SIGNER=http`, `ETA_SIGNER_URL/TOKEN`; issuer details in Settings → Money. Invoices and credit notes are generated and checked in the sandbox today |
| Geocoding & traffic-aware routing | Google Maps Platform key (Geocoding + Routes) or Mapbox token; or self-hosted OSRM | `GEOCODER`, `GOOGLE_MAPS_API_KEY`/`MAPBOX_TOKEN`, `OSRM_URL` |
| Premium map tiles (optional) | MapTiler / Mapbox / Stadia key | `VITE_MAP_TILE_URL` (build time) + `MAP_TILE_HOSTS` |
| Push notifications | Generate VAPID keys (free, one command) | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` |
| Android hero app on Google Play | Google Play developer account, upload keystore, Firebase project (`google-services.json`) for native push | `HERO_APP_URL` repo variable, `GOOGLE_SERVICES_JSON` secret; add release signing + `bundleRelease` to the workflow, then store listing, data-safety form (background location, camera) and an internal testing track |
| E-commerce connectors (Zid, Salla, YouCan, EasyOrders) | A test merchant account on each platform to verify signatures & payloads live | Brand portal → API & integrations |
| Partner carriers by API (Bosta, Aramex, Egypt Post, J&T…) | Partner contracts + API credentials | partner adapter interface (manual handoff works today) |

## Needs a decision or physical setup
| Item | Notes |
|---|---|
| iOS hero app (background GPS on iPhone) | The Capacitor shell in `apps/hero-android` can be extended to iOS; needs an Apple developer account and a Mac build. The PWA works on iPhone today (foreground GPS, camera scanning). |
| Hero advance eligibility | Defaults: 30 days with GoTurtle and 50 deliveries, up to a share of recent earnings (Settings → Money). Confirm the policy before announcing advances to heroes. |
| Two-step login for staff | Off by default. Ask staff to enrol from their profile, then switch on "required for staff" in Settings → Security. |
| Uptime counting | The status page counts periods with no health sample as downtime. If the Hostinger app is allowed to sleep, turn that off in Settings → Security, or keep the cron URL running every minute. |
| Hub scales & label printers | Any USB/Bluetooth scale that types into a field works with the Weigh mode; 4×6 thermal printers work with the label print view. |
| Insurance & claim liability policy | Set caps and windows in Ops → Settings → Finance. |

## Next product ideas
- Launch the first region found by the market study (East New Cairo) with the generated launch board, then the next phases.
- Delta cities (Tanta, Mansoura) on the same line-haul model as Alexandria.
- Brand-facing NPS / delivery experience scores next to the insights page.
- Demand-based surcharges driven by the forecast instead of fixed rules.
- Brand portal for the market study: let a brand upload its own export and see its rescue list.

Delivered in v1.2 (were ideas here): the WhatsApp assistant, time slots and peak-day pricing, Alexandria with hub-to-hub line-hauls.

## Engineering follow-ups (no external dependency)
- Partner carriers: move per-partner fees out of the encrypted credentials into `carrier_partners.feeCents/returnFeeCents` and link the virtual hero by a `courierId` column; index `orders.orderLinkId`.
- Claims: optional per-plan liability cap (today: declared value, else the Finance default cap).
- Weight re-pricing: when the recipient pays the fees, raise the amount to collect instead of charging the brand wallet.
- Forecast: widen the 80 % interval when demand is trending (point forecast MAPE ≈ 7 % on synthetic history; interval coverage too narrow).
- Web Push: re-register a rotated subscription from the service worker itself (today it re-registers the next time the profile/Me page opens).
- Partner carriers by API: the adapter interface and a 15-minute polling job exist; only the manual adapter is implemented.
- Native push in the Android app: add an endpoint to register device tokens and call `enableNativePush` from the hero app (tap routing is already wired).
- Opt-out by SMS: "STOP" works on WhatsApp, through the assistant and from Ops; route inbound SMS "STOP" into the same opt-out list.
- Customer-paid return fees: the hero app may still say "collect" at the warehouse hand-over (the ledger is correct).
- Public timeline notes are English only; translate them on the Arabic tracking page.
- City filter on the fulfilment and order lists (transfers already have one).
- Hero recruitment: allow changing the interview time without moving the applicant out of the interview stage.
- Landing page: show the pricing link in the mobile menu too.
- Incidents and error review need `settings.manage` (super admin); consider a dedicated permission so ops managers can post incidents.
- Rename the Swagger DTO classes that share a name across modules (`UpdateAddressDto`, `ReviewDocumentDto`, `ReasonDto`) before the next major `@nestjs/swagger`, which will reject duplicates.
- Status page: show "starting" rather than "down" for jobs during the first minute of a brand-new install.
- Time-slot labels use Western digits on Arabic pages (they come from the shared helper).
