# warehouse-prep

Medaltus warehouse FBA prep stations for VB Cosmetics / Dazzle Dry.

- **Prep station** (`#station`): staff tap their name and get the next batch for their product type (box count, box size, QA count), print 2x1 labels (box labels + FNSKU stickers) on the Zebra ZP 450, and mark boxes done.
- **Ashley · queue** (`#queue`): everything left on closed transfer requests, in priority order, slotted into Today / Tomorrow / later by daily capacity. Move up/down, pin, hold.
- **Progress** (`#progress`): output per person today vs target, and progress per transfer request.
- **Del · end of day** (`#eod`): today's finished boxes for Amazon's inbound upload file (copy or CSV).

## Where the data comes from

Same sources as the VB Cosmetics dashboard (Medaltus/VB-Cosmetics-Dashboard):

| What | Where |
| --- | --- |
| Approved units to prep | Closed transfer requests: `requests`, `approvals`, `request_status` tabs in "[A] VBC - Transfer Requests (internal)" |
| Seasonal velocity | `velocity` tab, same sheet |
| Amazon available + inbound | Latest day in "VB Cosmetics - Products" (Dazzle Dry / Vivian Valenty Skincare tabs) |
| FNSKUs | `fnsku` tab in "VB Cosmetics - Products" |
| Names + product type | Master SKU List (Medaltus Product Name, Category) |

This app writes its own tabs in the Transfer Requests sheet (created on first run):
`prep_log` (every box marked done), `prep_overrides` (pins, holds, moves), `prep_settings` (capacity, targets, `prep_start`, `mk_dims`), `prep_staff` (name, type `mk`/`lq`/`sys`, note, active, labels = `no` hides Print labels for that person), `prep_claims` (who is working on what).

## Station flow

Print labels (optional) → **Start prepping** (claims the batch; Ashley sees it under "On the floor now") → **Mark done**.
**End of day · hand off**: enter finished boxes + units already in the open box; finished boxes are credited to that person, the rest goes to a teammate (or anyone on that product type). **Put back on the list** releases it.

## 5-box sets (5 × 192 of one SKU, ship together)

On Start, a person can take all 5, or 3 or 2 and leave the rest as an open set part at the top of every lacquer list. Set boxes are held off Del's end-of-day list until all 5 are done; then all 5 appear that day. Weekdays 3:05 PM ET, `api/set-alert` emails `SET_ALERT_TO` about any unfinished set (move finished boxes to the set-hold area).

## Priority and box rules

- Out of stock on Amazon with nothing inbound first, then fewest days left = (available + inbound) ÷ seasonal daily velocity. Boxes prepped since Amazon's last daily numbers count as inbound.
- Each SKU gets up to about 7 days of stock per batch, then drops back so other SKUs get some too.
- Mini kits / flights: 48 per box. Lacquers: 960+ units → one set of 5 × 192 (16x12x12), sent together; otherwise 288 → 16x16x12, 192 → 16x12x12; small amounts combined into mixed boxes. System items: Base/Top Coat 240, Revive 150, Nail Prep 96 per box.

## Vercel environment variables

| Name | Value |
| --- | --- |
| `GOOGLE_WRITER_3_CLIENT_EMAIL` | same as the VB Cosmetics dashboard project |
| `GOOGLE_WRITER_3_PRIVATE_KEY` | same as the VB Cosmetics dashboard project |
| `FBA_PREP_PASSCODE` | the station passcode (entered once per iPad/computer) |
| `RESEND_API_KEY` | for the unfinished-set email (same key as the VBC dashboard's) |
| `SET_ALERT_TO` | comma-separated emails for the unfinished-set alert |
| `CRON_SECRET` | optional; protects the cron endpoint |

No build step and no dependencies. Framework preset: Other.
