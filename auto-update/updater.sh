#!/bin/sh
# docker-compose.auto-update.yml 의 updater 가 돈다. 새 이미지가 있고 열린 로그인 요청이 없을 때 passknock 만 바꾼다.
# 설치 폴더는 /project 다. 로그는 영어이고 `.env` 의 값이 섞일 수 있는 compose 의 출력은 버린다.
set -uf
interval=${PASSKNOCK_UPDATE_INTERVAL:-300}
trap 'exit 0' TERM INT
last=
# 바꾸기가 실패한 이미지와 다시 해 볼 때. 한 번 해 볼 때마다 서버가 60초 동안 새 요청을 거절해, 실패할 때마다
# 간격을 10분(주기가 길면 두 주기)부터 두 배로 늘린다(하루까지).
failed=
delay=0
retry_at=0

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
  docker ps "${1:--q}" --filter "label=com.docker.compose.project=$project" \
    --filter label=com.docker.compose.service=passknock --filter label=com.docker.compose.oneoff=False
}

image_of() { docker inspect --format '{{.Image}}' "$1"; }

# 도는 플랫폼의 이미지 내용. containerd 저장소의 ID 는 index digest 라 이 내용이 같아도 달라진다.
content() {
  docker image inspect --format '{{.Os}}/{{.Architecture}} {{.Created}} {{json .Config}} {{json .RootFS}}' "$1" 2>/dev/null
}

# 견줄 수 없으면 다르다고 본다. 같다고 잘못 보면 갱신이 영영 멈춘다.
same_image() {
  [ "$1" = "$2" ] && return
  one=$(content "$1") && other=$(content "$2") && [ -n "$one" ] && [ "$one" = "$other" ]
}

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
  if same_image "$running" "$latest"; then
    failed=
    [ "$last" = 'up to date' ] || say 'up to date'
    return
  fi

  # 실패한 이미지는 때가 될 때까지 서버에 묻지 않는다. 다른 이미지는 바로 해 본다.
  wanted=$(content "$latest") || wanted=$latest
  [ "$wanted" != "$failed" ] || [ "$(date +%s)" -ge "$retry_at" ] || return

  timeout 15 docker compose "$@" exec -T passknock passknock prepare-update >/dev/null 2>&1 </dev/null
  case $? in
    0) ;;
    3) say 'deferred: a new image is ready, but a login request is open'; return ;;
    2) say 'deferred: the running server is too old to be asked. Update it once by hand: docker compose up -d --wait'; return ;;
    *) say 'deferred: a new image is ready, but the running server did not answer'; return ;;
  esac

  # 답을 받자마자 바꾼다. 앞에서 돌리므로 바꾸는 중에 온 멈춤 신호는 다 바꾼 뒤에 받는다.
  if docker compose "$@" up -d --no-deps --no-build --wait --wait-timeout 60 passknock >/dev/null 2>&1 </dev/null &&
    same_image "$(image_of "$(passknock)")" "$latest"; then
    failed=
    say "replaced passknock: $(short "$running") -> $(short "$latest")"
    return
  fi
  if [ "$wanted" = "$failed" ]; then
    delay=$((delay * 2))
  else
    # 주기가 길면 두 주기부터 센다. 첫 간격이 주기보다 짧으면 주기마다 해 보게 된다.
    delay=600
    [ "$interval" -gt 300 ] 2>/dev/null && delay=$((interval * 2))
  fi
  [ "$delay" -le 86400 ] || delay=86400
  failed=$wanted
  retry_at=$(($(date +%s) + delay))
  # 새 이미지로 바뀐 뒤의 실패는 다시 해 보지 않는다. 뜨지 못한 컨테이너는 `ps -q` 에 없어 `-l` 로 찾는다.
  if same_image "$(image_of "$(passknock -lq)" 2>/dev/null)" "$latest"; then
    say 'failed: passknock was replaced with the new image but is not healthy. The updater leaves it as it is. See "docker compose logs passknock" and fix it by hand'
  else
    say "failed: passknock was not replaced by a healthy container. See \"docker compose logs passknock\". Trying this image again in about $((delay / 60)) minutes. To try now: docker compose restart updater"
  fi
}

echo "checking for a new passknock image every $interval seconds"
while :; do
  check
  interruptible sleep "$interval" || exit 1
done
