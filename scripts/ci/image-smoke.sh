#!/usr/bin/env bash
# 이미지가 compose 로 healthy 가 되고(OIDC 없이도), 컨테이너를 다시 만들어도 DB 가 남는지 본다.
# Tailscale 을 겹친 구성은 compose 설정만 본다. 로그인이 필요해 띄우지 않는다.
# PASSKNOCK_IMAGE 를 주면 그 이미지를 쓰고, 없으면 여기서 굽고 끝에 지운다.
set -euo pipefail
cd "$(dirname "$0")/../.."

port=${PASSKNOCK_HOST_PORT:-18080}
export PASSKNOCK_HOST_PORT=$port PASSKNOCK_PUBLIC_URL="http://localhost:$port"
# 시작에 필요한 값만 채운다. 제공자에는 로그인할 때 닿는다.
export PASSKNOCK_OIDC_ISSUER=https://id.example.com PASSKNOCK_OIDC_CLIENT_ID=smoke
export PASSKNOCK_OIDC_CLIENT_SECRET=smoke PASSKNOCK_ALLOWED_USERS=smoke
build=--no-build
remove=()
if [ -z "${PASSKNOCK_IMAGE:-}" ]; then
  export PASSKNOCK_IMAGE=passknock:smoke
  build=--build
  remove=(--rmi all)
fi

compose() { docker compose -p passknock-smoke "$@"; }
in_app() { compose exec -T passknock node --input-type=module -e "import { Database } from './server/src/db.ts'; const db = new Database(process.env.PASSKNOCK_DB); $1; db.close();"; }
cleanup() {
  status=$?
  [ "$status" -eq 0 ] || compose logs --no-color || true
  compose down -v "${remove[@]}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# 겹친 구성은 passknock 의 포트를 열지 않는다.
merged=$(compose -f docker-compose.yml -f docker-compose.tailscale.yml config)
[[ $merged != *published:* ]]

# OIDC 없이 공개 주소만으로 뜨고, 로그에 주소와 설치 코드를 낸다.
PASSKNOCK_OIDC_ISSUER='' PASSKNOCK_OIDC_CLIENT_ID='' PASSKNOCK_OIDC_CLIENT_SECRET='' PASSKNOCK_ALLOWED_USERS='' \
  compose up -d "$build" --wait --wait-timeout 60
started=$(compose logs --no-color passknock)
[[ $started == *"Public address: $PASSKNOCK_PUBLIC_URL"* && $started == *'Install code: '* ]]

compose up -d --no-build --wait --wait-timeout 60
test "$(compose exec -T passknock id -u)" != 0
curl -fsS -o /dev/null "http://127.0.0.1:$port/"
for path in app.js sw.js app.css manifest.webmanifest icon-192.png icon-512.png apple-touch-icon.png; do
  curl -fsS -o /dev/null "http://127.0.0.1:$port/$path"
done
[[ $(compose exec -T passknock passknock install-code) == 'Install code: '* ]]
in_app "db.addAgentToken('smoke', 'smoke', 'smoke', 0)"
before=$(compose ps -q passknock)
compose up -d --no-build --force-recreate --wait --wait-timeout 60
test "$(compose ps -q passknock)" != "$before"
in_app "if (db.agentByTokenHash('smoke') !== 'smoke') process.exit(1)"
echo "image-smoke: healthy with and without OIDC, non-root, DB kept after recreate, passknock install-code, tailscale override publishes no port"
