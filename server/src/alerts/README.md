# Room alerts

Each crossing produces one agent-signed `alert` node. The live room, sync replay and notification inbox use the same node ID. The payload records the observed price, reserve, quote time, comparison sample and Coingecko attribution.

| Device session request | Response |
| --- | --- |
| `POST /v1/alerts` with `room`, `token` (Solana mint), `kind`, `threshold` (positive decimal string) and `windowMinutes` for a move | `201 { rule }` |
| `GET /v1/alerts?room=<room>` | `{ rules }` for this device in this room |
| `DELETE /v1/alerts/:id` | `{ deleted: true }` for a rule owned by this device |
| `GET /v1/alerts/inbox?since=<cursor>` | `{ entries: [{ cursor, node }], nextSince }` |

`price_above` and `price_below` use strict USD price levels. `move_pct` compares either direction to earlier positive prices in the last 1 to 60 minutes. `liquidity_drop_pct` measures the decline from the highest positive reserve within that window. Its window defaults to 60 minutes. A percentage equal to the threshold qualifies.

The first fresh sample arms a rule. A false-to-true transition can fire once per 30 minutes. The evaluator remembers the side even during cooldown. Devices can create 50 rules each across rooms with 2000 rules across the server.

A device becomes an inbox recipient when its authenticated sync socket joins the room or it creates a rule there. Start with `since=0`. Process each page of up to 100 entries then persist `nextSince` for the next request. Deduplicate notifications by `node.id` across live sync and polling. Real routed responses are in `server/test/contracts/alerts-*.json`.

Run one server writer per `DATA_DIR`. `alerts.json` keeps rules, recent samples, membership and the latest 10000 receipts. With `DATA_DIR` unset the server uses the systemd state directory or local `data/`. It polls every 60000 milliseconds. `ALERT_INTERVAL_MS` sets the interval from 15000 milliseconds. Batches use the shared market service with up to 30 unique mints per read.
