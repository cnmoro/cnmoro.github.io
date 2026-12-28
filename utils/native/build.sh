#!/usr/bin/env bash
# Rebuilds ../wasm/*.wasm from pinned upstream commits plus the patches in patches/.
# Needs: git, cargo, and `rustup target add wasm32-wasip1`.
set -euo pipefail
cd "$(dirname "$0")"

fetch() { # name commit
  local dir=.upstream/$1
  [ -d "$dir" ] || git clone -q "https://github.com/cnmoro/$1" "$dir"
  git -C "$dir" checkout -qf "$2"
  git -C "$dir" apply "$PWD/patches/$1.patch"
}
fetch faster-indra ea695755b1ffe57fe0393554c9e697790f2060bb
fetch faster-tinyasr 96fdd3e1a386e3ed81bd2d2858f39d9674a582c9

export RUSTFLAGS="-C target-feature=+simd128,+bulk-memory,+nontrapping-fptoint -C link-arg=-zstack-size=4194304"
for crate in ocr asr; do
  (cd $crate-wasm && cargo build --release --target wasm32-wasip1)
  cp $crate-wasm/target/wasm32-wasip1/release/${crate}_wasm.wasm ../wasm/$crate.wasm
done
