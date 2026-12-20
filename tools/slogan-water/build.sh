#!/bin/sh
set -eu
cd "$(dirname "$0")"

# 使用 Zig 0.13.0 与 Binaryen 123。构建产物由 Vite 直接加载。
output="../../src/store/slogan-water"
temporary="$(mktemp -d)"
trap 'rm -rf "$temporary"' EXIT HUP INT TERM
zig cc -target wasm32-freestanding -std=c11 -nostdlib -Wl,--no-entry   -Wl,--export-memory -Wl,--strip-all -ffp-contract=off   -O3 -mbulk-memory -o "$temporary/solver.wasm" solver.c
wasm2js "$temporary/solver.wasm" --enable-bulk-memory -O1 -o "$temporary/kernel.js"
python3 generate.py "$temporary/kernel.js" "$temporary/kernel.generated.js"
cp "$temporary/solver.wasm" "$output/solver.wasm"
cp "$temporary/kernel.generated.js" "$output/kernel.generated.js"
