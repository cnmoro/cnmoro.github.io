# Notice of Modifications & Upstream Attribution

This project (`fast-dpdfnet`) is an independent open-source optimization toolkit and server-CPU streaming runtime created by **Suyash Singh** (originally built for **[Behalf](https://heybehalf.com)**), building upon the Apache-2.0 licensed **DPDFNet** models and architecture released by **Ceva, Inc.** (`Ceva-IP/DPDFNet`).

It is **not** an official Ceva product and is not endorsed by Ceva, Inc.

## Upstream Works & Citations

- **DPDFNet** — Daniel Rika, Nino Sapir, and Ido Gus (*"DPDFNet: Boosting DeepFilterNet2 via Dual-Path RNN"*, 2025, Apache License 2.0):
  - Code: https://github.com/ceva-ip/DPDFNet
  - Models: https://huggingface.co/Ceva-IP/DPDFNet
- **DeepFilterNet2** — Hendrik Schröter, Alberto N. Escalante-B., Tobias Rosenkranz, and Andreas Maier (*"DeepFilterNet2: Towards Real-Time Speech Enhancement on Embedded Devices for Full-Band Audio"*, 2022, MIT / Apache-2.0).

## Summary of Modifications (Apache License 2.0 §4b)

Whereas upstream `Ceva-IP/DPDFNet` exports static single-frame (`T = 1`, `B = 1`) ONNX graphs tailored for embedded DSPs, `fast-dpdfnet` introduces the following graph transformations and runtime components for x86-64 (`AVX2 + FMA`) and ARM64 (`NEON`) server CPUs:

1. **GroupedLinear Fusion (`graph_opt.py`, `batched_export.py`):** Replaces unrolled `Split -> {8, 16, 32} × Gemm -> Concat` subgraphs (`152` nodes in `dpdfnet_baseline.onnx`) with single vectorized 3D `Batched MatMul` or grouped `1×1` `Conv` operators.
2. **Algebraic Linear Convolution Composition (`graph_opt.py`, `batched_export.py`):** Pre-composes adjacent linear convolutions with no intervening activation (`df_conv0.1` + `df_conv0.2` -> single `[64, 2, 3, 3]` `Conv`, `4×` fewer MACs) and removes dynamic runtime shape arithmetic (`Shape -> Gather -> Div -> Slice`), restoring static shape inference across the decoder.
3. **Native ONNX `GRU` Fusion (`graph_opt.py`):** Reorders `[r, z, n] -> [z, r, h]` gate weights to collapse 14-node unrolled `GRUCell` subgraphs into single native `GRU(linear_before_reset=1)` operators while preserving `sherpa-onnx` metadata compatibility.
4. **Dynamic `[B, T]` Multi-Stream & Multi-Frame Streaming Graph (`batched_export.py`):** Reconstructs the causal streaming graph from upstream ONNX initializers with dynamic batch size `B` (concurrent audio streams) and chunk length `T` (`10ms` frames), eliminating per-10ms `153 KB` ring-buffer `Transpose`/`Slice`/`Concat` churn and converting memory-bound `GEMV` into L1/L2-cached `GEMM`.
5. **8-Lane SIMD Channel Alignment (`batched_export.py`):** Zero-pads `df_convp` from `5` to `8` channels per group (`10 -> 16` channels) so ONNX Runtime `MLAS` unlocks `8-wide` `Nchwc` `AVX2` SIMD kernels.
6. **Selective Per-Channel `QInt8` Quantization (`graph_opt.py`, `batched_export.py`):** Converts recurrent `Gemm` weights to `MatMul + Add` and applies 768-row per-channel symmetric `QInt8` quantization exclusively to recurrent bottlenecks while preserving `erb_fb`, `erb_inv_fb`, EMA normalizers, and complex deep filtering (`df_op`) in `FP32`.
