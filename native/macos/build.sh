#!/usr/bin/env bash
#
# Build the macOS Swift helper `topmost-mac` as a universal (arm64 + x86_64)
# binary at native/bin/macos/topmost-mac.
#
# Requirements: Xcode Command Line Tools only (swiftc, lipo, codesign from
# xcrun). No third-party dependencies, no SwiftPM.
#
# The script is idempotent: it always (re)builds both slices into a temp
# directory, merges + ad-hoc signs there, and only then replaces the output, so
# a failed build never leaves a half-written helper behind.
#
# Usage: native/macos/build.sh        (from anywhere)
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
OUT_DIR="${REPO_ROOT}/native/bin/macos"
OUT_BIN="${OUT_DIR}/topmost-mac"

DEPLOYMENT_TARGET="12.0"
ARCHS=(arm64 x86_64)

log() { printf '[build-macos] %s\n' "$*" >&2; }
die() { log "error: $*"; exit 1; }

command -v xcrun >/dev/null 2>&1 || die "xcrun not found; install the Xcode Command Line Tools (xcode-select --install)"

SWIFTC="$(xcrun --find swiftc 2>/dev/null || true)"
LIPO="$(command -v lipo || true)"
CODESIGN="$(command -v codesign || true)"
[ -n "$SWIFTC" ] || die "swiftc not found via xcrun"
[ -n "$LIPO" ] || die "lipo not found"
[ -n "$CODESIGN" ] || die "codesign not found"

SDK_PATH="$(xcrun --sdk macosx --show-sdk-path)"
[ -n "$SDK_PATH" ] && [ -d "$SDK_PATH" ] || die "could not locate the macOS SDK (xcrun --sdk macosx --show-sdk-path)"

# Collect the Swift sources deterministically. Only this directory is compiled.
SOURCES=()
while IFS= read -r source; do
    SOURCES+=("$source")
done < <(find "$SCRIPT_DIR" -maxdepth 1 -type f -name '*.swift' | LC_ALL=C sort)
[ "${#SOURCES[@]}" -gt 0 ] || die "no .swift sources found in ${SCRIPT_DIR}"

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/topmost-mac-build.XXXXXX")"
trap 'rm -rf "${TMP_DIR}"' EXIT

# Compiles all sources for one architecture. Extra arguments are appended after
# the standard flags. Returns non-zero and keeps stderr in $TMP_DIR/build-<arch>.log
# on failure (the log is only printed by the caller when the slice cannot be built).
compile_arch() {
    local arch="$1"
    local output="$2"
    shift 2
    "$SWIFTC" \
        -O \
        -swift-version 5 \
        -target "${arch}-apple-macos${DEPLOYMENT_TARGET}" \
        -sdk "$SDK_PATH" \
        -framework AppKit \
        -framework CoreGraphics \
        -framework ApplicationServices \
        "$@" \
        "${SOURCES[@]}" \
        -o "$output" 2>"${TMP_DIR}/build-${arch}.log"
}

SLICES=()
for arch in "${ARCHS[@]}"; do
    slice="${TMP_DIR}/topmost-mac-${arch}"
    log "compiling ${arch} (target ${arch}-apple-macos${DEPLOYMENT_TARGET})"
    if compile_arch "$arch" "$slice"; then
        SLICES+=("$slice")
        continue
    fi

    # Toolchain workaround: some Command Line Tools installs (seen on the macOS
    # 27 CLT, which is arm64-only) ship libswiftCompatibility56.a /
    # libswiftCompatibilityPacks.a without an x86_64 slice, while still being
    # force-loaded for x86_64 deployment targets below macOS 13. Linking the
    # x86_64 slice then fails only on the synthetic
    # __swift_FORCE_LOAD_$_swiftCompatibility* anchor symbols.
    #
    # In that specific case we retry with
    # -disable-autolinking-runtime-compatibility: it drops the force-load of the
    # back-deployment archives while keeping the macOS 12.0 code-generation mode.
    # This helper uses no concurrency/back-deployed runtime features (verified:
    # the undefined-symbol set of an arm64 build is identical with and without
    # the flag), so the x86_64 slice keeps minOS 12.0 and needs no shims.
    if [ "$arch" = "x86_64" ] && grep -q '__swift_FORCE_LOAD_\$_swiftCompatibility' "${TMP_DIR}/build-${arch}.log"; then
        log "warning: this Command Line Tools install has no x86_64 runtime-compatibility archives"
        log "warning: retrying x86_64 with -disable-autolinking-runtime-compatibility (minOS stays ${DEPLOYMENT_TARGET})"
        if compile_arch "$arch" "$slice" -disable-autolinking-runtime-compatibility; then
            SLICES+=("$slice")
            continue
        fi
    fi

    cat "${TMP_DIR}/build-${arch}.log" >&2
    die "failed to compile ${arch} slice"
done

staged="${TMP_DIR}/topmost-mac-universal"
log "creating universal binary with lipo"
"$LIPO" -create "${SLICES[@]}" -output "$staged"

log "ad-hoc codesigning"
"$CODESIGN" --force --sign - --identifier "com.topmost.macos.helper" --timestamp=none "$staged" >/dev/null

# Verify before publishing: both slices must be present.
archs_out="$("$LIPO" -archs "$staged")"
for arch in "${ARCHS[@]}"; do
    case " ${archs_out} " in
        *" ${arch} "*) ;;
        *) die "missing ${arch} slice in ${staged} (got: ${archs_out})" ;;
    esac
done

mkdir -p "$OUT_DIR"
chmod +x "$staged"
mv -f "$staged" "$OUT_BIN"

log "ok: ${OUT_BIN} (${archs_out})"
