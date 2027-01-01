#!/usr/bin/env bash
# Rebuilds ../wasm/*.wasm from pinned upstream commits plus the patches in patches/.
# Needs: git, cargo, and `rustup target add wasm32-wasip1`.
# `build.sh model` also remakes ../model from NVIDIA's weights (a 400 MB download).
set -euo pipefail
cd "$(dirname "$0")"

fetch() { # name commit
  local dir=.upstream/$1
  [ -d "$dir" ] || git clone -q "https://github.com/cnmoro/$1" "$dir"
  git -C "$dir" cat-file -e "$2^{commit}" 2>/dev/null || git -C "$dir" fetch -q origin
  git -C "$dir" checkout -qf "$2"
  if [ -f "patches/$1.patch" ]; then git -C "$dir" apply "$PWD/patches/$1.patch"; fi
}
fetch faster-indra ea695755b1ffe57fe0393554c9e697790f2060bb
fetch faster-tinyasr 96fdd3e1a386e3ed81bd2d2858f39d9674a582c9
fetch nemotron-diarization-optimized 66860dc315da59f50eed3003fa7a69db8f175b14

export RUSTFLAGS="-C target-feature=+simd128,+bulk-memory,+nontrapping-fptoint -C link-arg=-zstack-size=4194304"
for crate in ocr asr; do
  (cd $crate-wasm && cargo build --release --target wasm32-wasip1)
  cp $crate-wasm/target/wasm32-wasip1/release/${crate}_wasm.wasm ../wasm/$crate.wasm
done

# the speaker model's engine twice: browsers without relaxed SIMD get the plain build
for variant in "diar" "diar-relaxed,+relaxed-simd"; do
  IFS=, read -r name extra <<< "$variant,"
  (cd diar-wasm && RUSTFLAGS="${RUSTFLAGS/nontrapping-fptoint/nontrapping-fptoint${extra:+,$extra}}" \
    cargo build --release --target wasm32-wasip1 --target-dir "target/$name")
  cp "diar-wasm/target/$name/wasm32-wasip1/release/diar_wasm.wasm" "../wasm/$name.wasm"
done

if [ "${1:-}" = model ]; then
  tmp=$(mktemp -d)
  curl -fL -o "$tmp/model.safetensors" \
    https://huggingface.co/nvidia/Nemotron-3-Diarization/resolve/main/model.safetensors
  (cd .upstream/nemotron-diarization-optimized && cargo run --release --bin convert -- "$tmp/model.safetensors" "$tmp/diar.ndz")
  split -n 5 -d -a 1 "$tmp/diar.ndz" ../model/diar-q8.ndz.
  echo "model: $(stat -c %s "$tmp/diar.ndz") bytes (BYTES in ../diar-worker.js must match)"
  rm -r "$tmp"
fi
