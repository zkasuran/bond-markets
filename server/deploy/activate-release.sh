#!/usr/bin/env bash
# Run on the host by deploy.sh. The release archive arrives on stdin.
set -euo pipefail
umask 022

root=$1
domain=$2
port=$3
unit=bond-markets.service
mkdir -p -- "$root/releases"
exec 9>"$root/.deploy.lock"
if ! flock -n 9; then
  printf 'Another Bond Markets deploy is in progress.\n' >&2
  exit 1
fi

for name in current previous; do
  link="$root/$name"
  if [[ -e $link || -L $link ]]; then
    ref=$(readlink -- "$link" || true)
    if [[ ! $ref =~ ^releases/release\.[A-Za-z0-9]{8}$ || ! -d $root/$ref || -L $root/$ref ]]; then
      printf 'Unexpected release pointer: %s.\n' "$name" >&2
      exit 1
    fi
  fi
done
active=$(readlink -- "$root/current" || true)
backup=${active:-$(readlink -- "$root/previous" || true)}

release=$(mktemp -d "$root/releases/release.XXXXXXXX")
target="releases/${release##*/}"
promoted=0

point_to() {
  ln -sfn -- "$2" "$release/.switch" && mv -Tf -- "$release/.switch" "$root/$1"
}

finish() {
  local status=$?
  if (( ! promoted )); then
    if [[ $(readlink -- "$root/current" || true) == "$target" ]]; then
      printf 'Release check failed. Restore the prior service state.\n' >&2
      if [[ -n $active ]]; then
        if ! point_to current "$active" || ! sudo -n systemctl restart "$unit"; then
          printf 'Could not restore the prior release. Check the service.\n' >&2
        fi
      elif sudo -n systemctl stop "$unit"; then
        rm -f -- "$root/current"
      else
        printf 'Could not stop the first release. Check the service.\n' >&2
      fi
    fi
    if [[ $(readlink -- "$root/current" || true) != "$target" ]]; then
      rm -rf -- "$release"
    fi
  fi
  exit "$status"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM

printf 'Unpack the release on the host.\n'
tar -xzf - --no-same-owner --no-same-permissions -C "$release"
commit=$(<"$release/server/dist/git-commit")
# Match server/.npmrc's install-links setting for the vendored file dependency.
printf 'Install production dependencies with npm ci --omit=dev --install-links.\n'
(cd -- "$release/server" && npm ci --omit=dev --install-links --no-audit --no-fund)
chmod -R a+rX -- "$release"

wait_for_health() {
  local deadline=$((SECONDS + 45))
  until systemctl is-active --quiet "$unit" && \
    curl -q --noproxy '*' --fail --silent --max-time 5 --max-filesize 4096 \
      -H "Host: $domain" "http://127.0.0.1:$port/healthz" | \
    node -e '
      try {
        const health = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
        if (health.ok === true && health.commit === process.argv[1]) process.exit(0);
      } catch {}
      process.exit(1);
    ' "$commit"; do
    (( SECONDS < deadline )) || return 1
    sleep 1
  done
}

printf 'Make the staged release current and restart %s.\n' "$unit"
point_to current "$target"
sudo -n systemctl restart "$unit"
printf 'Check that the running server reports commit %s.\n' "$commit"
wait_for_health

printf 'Keep one previous release for rollback.\n'
if [[ -n $backup ]]; then
  point_to previous "$backup"
fi
promoted=1
for old in "$root"/releases/release.*; do
  [[ ${old##*/} =~ ^release\.[A-Za-z0-9]{8}$ && -d $old && ! -L $old ]] || continue
  old_target="releases/${old##*/}"
  [[ $old_target == "$target" || $old_target == "$backup" ]] || rm -rf -- "$old"
done
