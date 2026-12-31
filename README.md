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

Print labels (optional; `labels` = `no` in prep_staff hides it) → **Start prepping** (Ashley sees it under "On the floor now") → **Mark done** → the app says which rack: today's or tomorrow's.
**End of day · hand off**: finished boxes + units in the open box; finished boxes are credited to that person, the app hands the rest to the teammate with the most time today, and the person's day ends (their remaining work is re-spread). **Done for the day** does the same with nothing in progress. **Put back on the list** (Ashley only, on the queue page) releases a started batch without finishing it.

## Who gets what (scheduler)

Ashley sets today's crew on the queue page (on / off, FBA from, leaves at; defaults from prep_staff `fba_from` / `leaves_at`). Highest priority first, each batch goes to whoever of that product type is free soonest and can finish before they leave. Pace = the person's own recent minutes per unit (3+ timed batches), else the daily targets. Handed-over work goes first. Homebase shift data can replace the manual crew times later.

## 5-box sets (5 × 192 of one SKU, ship together)

Starting a set claims box 1; boxes 2–5 are handed out one box at a time by the scheduler. Set boxes wait on tomorrow's rack and stay off Del's list until all 5 are done; the person who finishes the 5th is told to move all 5 to today's rack (if today's list isn't locked).

## Del's lock

Del locks today's list when she pulls the official file (~3:30 PM for the 4 PM UPS pickup). Boxes finished after the lock go on tomorrow's rack and load into the next shipment's list. Copy / CSV work any number of times.

## Vercel environment variables

| Name | Value |
| --- | --- |
| `GOOGLE_WRITER_3_CLIENT_EMAIL` | same as the VB Cosmetics dashboard project |
| `GOOGLE_WRITER_3_PRIVATE_KEY` | same as the VB Cosmetics dashboard project |
| `FBA_PREP_PASSCODE` | the station passcode (entered once per iPad/computer) |

No build step and no dependencies. Framework preset: Other.

## Work calendar

Closed on weekends except Black Friday weekend (the Sat/Sun after Thanksgiving), and on the Medaltus holiday list (`CLOSED_DAYS` in lib/data.js; extra dates can go in prep_settings → `closed_days`). Day slots, "next shipment" for Del, and the crew all follow it; on a closed day nobody is on the crew unless Ashley turns someone on. No lunch scheduling.

## ShipStation stores → stations

`lib/stations.js` maps every active ShipStation store to the station that prints + pulls its orders (Station 1 seller-fulfilled + Luccini, 2 3PL brands, 3 Skinuva, 4 Dazzle Dry). Stores marked `confirm` are assumptions to check with Ashley (`ASHLEY_QUESTIONS`). A new store not in the list shows as unassigned on Ashley's page. Cloud Cafe, PB & Jay, skinside SEOUL and The Crème Shop are Amazon partnerships, not 3PL, so they have no ShipStation store.

Label timing: orders in before 1 PM ET ship today; the last print after 1 PM takes every order up to that moment, and orders after it count toward tomorrow.
