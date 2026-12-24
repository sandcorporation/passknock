#!/bin/sh
# docker-compose.auto-update.yml 의 updater 가 돈다. 새 이미지가 있고 열린 로그인 요청이 없을 때 passknock 만 바꾼다.
# 설치 폴더는 /project 다. 로그는 영어이고 `.env` 의 값이 섞일 수 있는 compose 의 출력은 버린다.
set -uf
interval=${PASSKNOCK_UPDATE_INTERVAL:-300}
trap 'exit 0' TERM INT
last=

say() {
  echo "$1"
  last=$1
}

# 뒤로 띄우고 기다려야 기다리는 동안에도 멈추라는 신호가 닿는다.
interruptible() {
  "$@" &
  wait $!
}

# 컨테이너의 compose 라벨. Windows 호스트의 경로는 `/` 로 바꾼다.
label() { docker inspect --format "{{index .Config.Labels \"com.docker.compose.$2\"}}" "$1" 2>/dev/null | tr '\134' /; }

passknock() {
  docker ps -q --filter "label=com.docker.compose.project=$project" \
    --filter label=com.docker.compose.service=passknock --filter label=com.docker.compose.oneoff=False
}

image_of() { docker inspect --format '{{.Image}}' "$1"; }

short() { echo "${1#sha256:}" | cut -c1-12; }

check() {
  project=$(label "$(hostname)" project)
  [ -n "$project" ] || { say 'failed: cannot reach Docker'; return; }
  container=$(passknock)
  [ -n "$container" ] || { say 'deferred: passknock is not running'; return; }

  # 지금 컨테이너를 띄운 프로젝트 이름과 파일로 부른다. 다르면 다른 프로젝트나 다른 설정의 컨테이너가 뜬다.
  directory=$(label "$container" project.working_dir)
  files=$(label "$container" project.config_files)
  env_files=$(label "$container" project.environment_file)
  set -- -p "$project" --project-directory /project
  old_ifs=$IFS
  IFS=,
  for file in $files; do set -- "$@" -f "/project/${file#"$directory"/}"; done
  for file in $env_files; do set -- "$@" --env-file "/project/${file#"$directory"/}"; done
  IFS=$old_ifs

  interruptible docker compose "$@" pull --quiet passknock >/dev/null 2>&1 ||
    { say 'failed: cannot pull the image. Run "docker compose pull passknock" to see why'; return; }
  image=$(docker compose "$@" config --images passknock 2>/dev/null)
  running=$(image_of "$container")
  latest=$(docker image inspect --format '{{.Id}}' "$image" 2>/dev/null) ||
    { say 'failed: cannot find the pulled image. Run "docker compose config" to check the configuration'; return; }
  if [ "$latest" = "$running" ]; then
    [ "$last" = 'up to date' ] || say 'up to date'
    return
  fi

  timeout 15 docker compose "$@" exec -T passknock passknock prepare-update >/dev/null 2>&1 </dev/null
  case $? in
    0) ;;
    3) say 'deferred: a new image is ready, but a login request is open'; return ;;
    2) say 'deferred: the running server is too old to be asked. Update it once by hand: docker compose up -d --wait'; return ;;
    *) say 'deferred: a new image is ready, but the running server did not answer'; return ;;
  esac

  # 답을 받자마자 바꾼다. 앞에서 돌리므로 바꾸는 중에 온 멈춤 신호는 다 바꾼 뒤에 받는다.
  if docker compose "$@" up -d --no-deps --no-build --wait --wait-timeout 60 passknock >/dev/null 2>&1 </dev/null &&
    [ "$(image_of "$(passknock)")" = "$latest" ]; then
    say "replaced passknock: $(short "$running") -> $(short "$latest")"
  else
    say 'failed: passknock was not replaced by a healthy container. See "docker compose logs passknock"'
  fi
}

echo "checking for a new passknock image every $interval seconds"
while :; do
  check
  interruptible sleep "$interval" || exit 1
done
