#!/usr/bin/env bash
# 고정한 판의 actionlint 를 받아 워크플로를 검사한다. PATH 에 shellcheck 가 있으면 run 블록도 본다.
set -euo pipefail
cd "$(dirname "$0")/../.."
version=1.7.12
if ! command -v actionlint >/dev/null; then
  directory=$(mktemp -d)
  trap 'rm -rf "$directory"' EXIT
  arch=$(uname -m | sed 's/x86_64/amd64/; s/aarch64/arm64/')
  name="actionlint_${version}_linux_${arch}.tar.gz"
  base="https://github.com/rhysd/actionlint/releases/download/v${version}"
  curl -fsSL -o "$directory/$name" "$base/$name"
  curl -fsSL "$base/actionlint_${version}_checksums.txt" | grep " $name\$" | (cd "$directory" && sha256sum -c --quiet)
  tar -xzf "$directory/$name" -C "$directory" actionlint
  PATH="$directory:$PATH"
fi
actionlint -color
