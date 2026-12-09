#!/usr/bin/env bash
# Builds the Linux helper image-less and runs its X11 integration test in Docker.
# Usage: test/integration/run-linux-docker.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HELPER_DIR="${ROOT}/native/bin/linux-amd64"
if [[ ! -x "${HELPER_DIR}/topmost-helper" ]]; then
  echo "missing ${HELPER_DIR}/topmost-helper; run: node scripts/build-native.cjs --for linux" >&2
  exit 1
fi

docker run --rm \
  --platform linux/amd64 \
  -v "${HELPER_DIR}:/opt/topmost:ro" \
  -v "${ROOT}/test/integration:/opt/tests:ro" \
  ubuntu:22.04 \
  bash -lc "apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq xvfb openbox xterm x11-utils python3 >/dev/null && bash /opt/tests/linux-x11.sh"
