# Deploy the Bond Markets server

The server runs as `bond-markets` on `127.0.0.1:8791`. Caddy terminates HTTPS and forwards the API, event streams and room WebSockets. Releases live in `/opt/bond-markets`; the service keeps its data in `/var/lib/bond-markets`.

## Prepare the host once

Use a Linux host with systemd, Caddy 2, Node.js 22 and npm on the system path. The deploy uses Bash, GNU tar, `flock` and `curl` on the host. Point the public DNS name at the host and open ports 80 and 443 for Caddy.

From the repository root, set your SSH login and hostname. Install the local build dependencies once and copy the templates:

```bash
HOST=deploy@market-vm
DOMAIN=markets.example.com
PORT=8791

npm --prefix server ci --no-audit --no-fund
scp server/deploy/bond-markets.service server/.env.example "$HOST:"
sed -e "s/@DOMAIN@/$DOMAIN/g" -e "s/@PORT@/$PORT/g" server/deploy/Caddyfile \
  | ssh "$HOST" 'cat > "$HOME/bond-markets.caddy"'
ssh "$HOST"
```

On the host as the deploy login:

```bash
getent passwd bond-markets >/dev/null || \
  sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin bond-markets
sudo install -d -m 0755 -o "$(id -un)" -g "$(id -gn)" /opt/bond-markets
sudo install -m 0644 ~/bond-markets.service /etc/systemd/system/bond-markets.service
sudo test -e /etc/bond-markets.env || \
  sudo install -m 0600 ~/.env.example /etc/bond-markets.env
sudoedit /etc/bond-markets.env
```

Set `IDENTITY_DOMAIN` to the public hostname. Keep `HOST=127.0.0.1` and match `PORT` to the Caddy site and deploy command. Set `COINGECKO_API_KEY` for market data and a stable `SESSION_SECRET` for device sessions. Set `SYNC_ALLOW_MISSING_ORIGIN=1` if native clients connect without the Origin header. The env file stays on the host across releases.

Permit the deploy login to restart this unit and to stop a failed first release. Open `sudo visudo -f /etc/sudoers.d/bond-markets` and add the rule below with `deploy` replaced by the SSH login if needed:

```sudoers
deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart bond-markets.service, /usr/bin/systemctl stop bond-markets.service
```

Enable the unit and install the site block:

```bash
sudo systemctl daemon-reload
sudo systemctl enable bond-markets.service
sudo install -d -m 0755 /etc/caddy/sites
sudo install -m 0644 ~/bond-markets.caddy /etc/caddy/sites/bond-markets.caddy
sudoedit /etc/caddy/Caddyfile
```

Add this line once at the top level of the Caddyfile to include the site:

```caddyfile
import /etc/caddy/sites/*.caddy
```

```bash
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl reload caddy
exit
```

## Ship a release

From the repository root on a committed checkout:

```bash
server/deploy/deploy.sh "$HOST" "$DOMAIN" --port "$PORT"
server/deploy/deploy.sh "$HOST" "$DOMAIN" --port "$PORT" --yes
curl --fail --silent --show-error "https://$DOMAIN/healthz"
```

The first command prints the plan without contacting the host. `--yes` compiles the pinned source locally and transfers `server/dist/`, the two npm manifests and `vendor/`. The host runs `npm ci --omit=dev --install-links` in a fresh directory. `--install-links` packs the vendored dependency the same way as the local npm configuration. The script switches `current`, restarts the unit and checks the running commit on loopback. A failed activation restores the prior release. After a successful update, `previous` points to the single retained backup.

`/healthz` returns HTTP 200 when the server is up. It includes `ok`, the package `version`, the Git `commit` and `coingecko.reachable`. The API checks CoinGecko Pro with a single `/ping` and caches the outcome for 60 seconds. A false reachability value shows that the upstream check did not succeed. Use `/health` for liveness alone.

To check logs and installed releases from the deploy terminal:

```bash
ssh -t "$HOST" 'sudo journalctl -u bond-markets.service -n 50 --no-pager'
ssh "$HOST" 'ls -l /opt/bond-markets/current /opt/bond-markets/previous'
```
