#!/usr/bin/env bash
set -euo pipefail

usage() {
  printf 'Usage: %s HOST DOMAIN [--port PORT] [--yes]\n' "${0##*/}"
  printf 'Without --yes, print the plan and exit without connecting.\n'
}

die() {
  printf '%s\n' "$*" >&2
  exit 2
}

apply=0
port=8791
args=()
while (( $# )); do
  case "$1" in
    --yes) apply=1 ;;
    --port)
      (( $# >= 2 )) || die 'Missing value for --port.'
      port=$2
      shift
      ;;
    --help|-h) usage; exit 0 ;;
    -*) die 'Unknown option. See --help.' ;;
    *) args+=("$1") ;;
  esac
  shift
done
if (( ${#args[@]} != 2 )); then
  usage >&2
  exit 2
fi
host=${args[0]}
domain=${args[1]}
label='[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?'
[[ $host =~ ^([A-Za-z0-9_.-]+@)?[A-Za-z0-9_.:-]+$ ]] || die 'HOST must be an SSH host or user@host.'
[[ ${#domain} -le 253 && $domain =~ ^${label}(\.${label})+$ ]] || die 'DOMAIN must be a DNS name.'
[[ $port =~ ^[1-9][0-9]{0,4}$ ]] && (( port >= 1024 && port <= 65535 )) || die 'PORT must be in 1024..65535.'

printf 'Target: %s (%s), loopback port %s\n' "$host" "$domain" "$port"
if (( ! apply )); then
  printf '%s\n' \
    'Dry run. No SSH connection or local build.' \
    '1. Build the committed server source with npm run build.' \
    '2. Stream dist/, package.json, package-lock.json and vendor/ to a staged release.' \
    '3. Run npm ci --omit=dev --install-links on the host.' \
    '4. Switch the current release, restart bond-markets.service and verify its commit.' \
    '5. Keep the previous release as the sole backup after a successful check.' \
    'Pass --yes to apply this plan.'
  exit 0
fi

deploy_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
root=$(cd -- "$deploy_dir/../.." && pwd)
remote_root=/opt/bond-markets
if [[ -n $(git -C "$root" status --porcelain -- server/src server/tsconfig.json \
    server/package.json server/package-lock.json server/deploy vendor) ]]; then
  die 'Commit changes to the release inputs before deploying.'
fi
commit=$(git -C "$root" rev-parse --verify HEAD)
[[ -d $root/server/node_modules ]] || die 'Install local server dependencies before deploying.'

staging=$(mktemp -d)
trap 'rm -rf -- "$staging"' EXIT
printf 'Build server commit %s locally.\n' "$commit"
git -C "$root" archive "$commit" -- server/src server/tsconfig.json server/package.json server/package-lock.json vendor \
  | tar -xf - -C "$staging"
ln -s -- "$root/server/node_modules" "$staging/server/node_modules"
(cd -- "$staging/server" && npm run build)
[[ -f $staging/server/dist/index.js ]] || die 'The build did not emit dist/index.js.'
printf '%s\n' "$commit" > "$staging/server/dist/git-commit"

# SSH sends a command string to the login shell. Quote the script with POSIX
# single quotes so it works with a non-Bash login shell. Arguments were validated above.
remote_script=$(<"$deploy_dir/activate-release.sh")
printf -v command "bash -c '%s' -- %s %s %s" "${remote_script//\'/\'\\\'\'}" "$remote_root" "$domain" "$port"
printf 'Upload the compiled server and vendored dependencies.\n'
tar -czf - -C "$staging" server/dist server/package.json server/package-lock.json vendor \
  | ssh -T -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -- "$host" "$command"
printf 'Deployed %s. Public health: https://%s/healthz\n' "$commit" "$domain"
