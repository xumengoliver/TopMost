#!/usr/bin/env bash
# Build the TopMost Go native helper (Windows / Linux).
#
# Usage:
#   ./build.sh                              # build for the current platform
#   ./build.sh <goos> <goarch>              # cross compile into native/bin/<goos>-<goarch>
#   ./build.sh <goos> <goarch> <output-dir> # cross compile into output-dir
#
# Contract (consumed by scripts/build-native.mjs):
#   - the executable is written to <output-dir>/topmost-helper[.exe]
#   - the final executable path is printed on the last stdout line
#   - all diagnostics go to stderr
#   - building for darwin/macOS is a no-op: macOS uses the Swift helper
#     (native/macos), so the script prints a notice and exits 0.
#
# <goos> accepts windows|win32|linux|darwin, <goarch> accepts amd64|x64|arm64.
# The Go toolchain is located through $GO, $PATH, /opt/homebrew/bin/go,
# /opt/homebrew/opt/go/bin/go, /usr/local/go/bin/go or /usr/local/bin/go.
#
# Examples:
#   ./build.sh windows amd64 native/bin/windows-amd64
#   ./build.sh linux arm64 native/bin/linux-arm64
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." >/dev/null 2>&1 && pwd)"
INVOCATION_DIR="$(pwd)"

log() { printf '%s\n' "$*" >&2; }

find_go() {
  if [[ -n "${GO:-}" && -x "${GO}" ]]; then
    printf '%s\n' "${GO}"
    return 0
  fi
  local candidate
  for candidate in \
    "$(command -v go 2>/dev/null || true)" \
    /opt/homebrew/bin/go \
    /opt/homebrew/opt/go/bin/go \
    /usr/local/go/bin/go \
    /usr/local/bin/go; do
    if [[ -n "${candidate}" && -x "${candidate}" ]]; then
      printf '%s\n' "${candidate}"
      return 0
    fi
  done
  log "error: Go toolchain not found."
  log "       Install it with 'brew install go' (expected at /opt/homebrew/bin/go)"
  log "       or point the GO environment variable at the go binary."
  return 1
}

# normalize_goos maps uname / Node.js platform names to a GOOS value.
normalize_goos() {
  case "$1" in
    windows | win32) printf 'windows' ;;
    mingw* | msys* | cygwin*) printf 'windows' ;;
    darwin | macos | mac) printf 'darwin' ;;
    linux) printf 'linux' ;;
    *) printf '%s' "$1" ;;
  esac
}

# normalize_goarch maps uname -m / Node.js arch names to a GOARCH value.
normalize_goarch() {
  case "$1" in
    amd64 | x64 | x86_64) printf 'amd64' ;;
    arm64 | aarch64) printf 'arm64' ;;
    *) printf '%s' "$1" ;;
  esac
}

# build_one <goos> <goarch> <absolute-output-dir>
# Prints the executable path on stdout and exits 0 on success.
build_one() {
  local goos="$1"
  local goarch="$2"
  local outdir="$3"

  case "${goos}" in
    darwin)
      log "note: macOS uses the Swift helper (native/macos), nothing to build here."
      return 0
      ;;
    windows | linux) ;;
    *)
      log "error: unsupported goos '${goos}' (expected windows, linux or darwin)"
      return 2
      ;;
  esac

  local go
  go="$(find_go)"

  local exe_name='topmost-helper'
  local ldflags='-s -w'
  if [[ "${goos}" == 'windows' ]]; then
    exe_name='topmost-helper.exe'
    # -H=windowsgui hides the console window (docs/helper-protocol.md §1).
    ldflags="-s -w -H=windowsgui"
  fi

  mkdir -p "${outdir}"
  log "building ${goos}/${goarch} -> ${outdir}/${exe_name}"
  (
    cd "${SCRIPT_DIR}"
    CGO_ENABLED=0 GOOS="${goos}" GOARCH="${goarch}" "${go}" build \
      -trimpath \
      -buildvcs=false \
      -ldflags "${ldflags}" \
      -o "${outdir}/${exe_name}" \
      .
  )

  local exe="${outdir}/${exe_name}"
  if [[ ! -f "${exe}" ]]; then
    log "error: build did not produce ${exe}"
    return 1
  fi
  if [[ "${goos}" != 'windows' ]]; then
    chmod +x "${exe}"
  fi
  printf '%s\n' "${exe}"
}

# default_outdir <goos> <goarch> prints the Electron dev layout directory.
default_outdir() {
  printf '%s\n' "${REPO_ROOT}/native/bin/$1-$2"
}

# absolute_outdir <dir> resolves a possibly relative output directory against
# the directory the script was invoked from.
absolute_outdir() {
  local outdir="$1"
  if [[ "${outdir}" != /* ]]; then
    outdir="${INVOCATION_DIR}/${outdir}"
  fi
  mkdir -p "${outdir}"
  cd "${outdir}" && pwd
}

main() {
  case "$#" in
    0)
      local goos goarch
      goos="$(normalize_goos "$(uname -s | tr '[:upper:]' '[:lower:]')")"
      goarch="$(normalize_goarch "$(uname -m)")"
      if [[ "${goos}" == 'darwin' ]]; then
        log "note: macOS uses the Swift helper (native/macos), nothing to build here."
        exit 0
      fi
      local outdir
      outdir="$(default_outdir "${goos}" "${goarch}")"
      build_one "${goos}" "${goarch}" "${outdir}"
      ;;
    2)
      build_one "$(normalize_goos "$1")" "$(normalize_goarch "$2")" \
        "$(default_outdir "$(normalize_goos "$1")" "$(normalize_goarch "$2")")"
      ;;
    3)
      build_one "$(normalize_goos "$1")" "$(normalize_goarch "$2")" \
        "$(absolute_outdir "$3")"
      ;;
    1)
      log "usage: $0                              # build for the current platform"
      log "       $0 <goos> <goarch>              # cross compile into native/bin/<goos>-<goarch>"
      log "       $0 <goos> <goarch> <output-dir> # cross compile into <output-dir> (goos: windows|linux|darwin, win32 accepted)"
      exit 2
      ;;
    *)
      log "usage: $0 [<goos> <goarch> [<output-dir>]]"
      exit 2
      ;;
  esac
}

main "$@"
