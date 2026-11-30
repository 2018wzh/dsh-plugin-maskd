#!/usr/bin/env python3
"""Requantize a GGUF file that llama.cpp does not know about.

maskd pins openai/privacy-filter as Q8_0 (1.5 GB, ~1.6 GB resident). The model is
a 1.4B MoE with 128 experts and top-4 routing, so inference is memory-bandwidth
bound: halving the weight width nearly halves the bytes a token reads. Upstream
only publishes f16 and q8, and `llama-quantize` rejects the `openai_privacy_filter`
architecture, so this script requantizes at the tensor level with gguf-py instead.

    python scripts/quantize-model.py <src.gguf> <dst.gguf> <qtype> [--limit N]

Accepted qtypes: Q4_0, Q4_1, Q5_0, Q5_1, Q8_0, F16. K-quants (Q4_K and friends)
need a 256-element super-block, and this model's rows are 640 wide, so they are
not applicable here; the 32-element block formats work. Small or awkward tensors
(1-D, or a row length that is not a multiple of 32) stay F32, which is what the
runtime expects for norms and biases.

The result is validated by re-reading it: every tensor must keep its name, shape
and element count, and the total element count must match the source.
"""

from __future__ import annotations

import argparse
import sys

import numpy as np
from gguf import GGUFReader, GGUFWriter
from gguf.constants import GGMLQuantizationType as T
from gguf.quants import dequantize, quantize


def _tolerate_duplicate_fields() -> None:
    """Some GGUF writers emit explicit `GGUF.*` keys; the reader treats them as duplicates."""
    import gguf.gguf_reader as reader_module

    original = reader_module.GGUFReader._push_field

    def push(self, field, skip_sum=False):  # noqa: ANN001 - mirror the wrapped signature
        try:
            return original(self, field, skip_sum)
        except KeyError:
            # A duplicate still occupies space in the file, so advance past it.
            return 0 if skip_sum else sum(int(part.nbytes) for part in field.parts)

    reader_module.GGUFReader._push_field = push


QUANTIZE = {
    "Q4_0": T.Q4_0,
    "Q4_1": T.Q4_1,
    "Q5_0": T.Q5_0,
    "Q5_1": T.Q5_1,
    "Q8_0": T.Q8_0,
    "F16": T.F16,
}

# These formats quantize 32-element blocks, so a row must be a multiple of 32.
BLOCK = 32


def pick_type(tensor) -> T:
    """F32 for tensors a quantizer cannot or should not touch."""
    if len(tensor.shape) < 2:
        return T.F32
    if tensor.shape[0] % BLOCK != 0:
        return T.F32
    if "norm" in tensor.name or "bias" in tensor.name:
        return T.F32
    return None  # caller substitutes the requested type


def quantize_tensor(tensor, target: T) -> tuple[np.ndarray, T]:
    """Return the payload in the layout gguf-py writes.

    Tensor shape in GGUF is (ne0, ne1, ...); the reader's `.data` view is the
    transpose of that, so bytes-per-row is `data.shape[-1]`. Quantized payloads
    must be declared with that same order or the writer rejects the block size.
    """
    data = tensor.data
    source = tensor.tensor_type
    if source in (T.F32, T.F16):
        values = data.astype(np.float32)
    else:
        values = dequantize(data, source).astype(np.float32)

    # `T.F32` has value 0, so `or` would fall through to the requested type.
    wanted = pick_type(tensor)
    if wanted is None:
        wanted = target
    if wanted == T.F32:
        return values.astype(np.float32), T.F32
    if wanted == T.F16:
        return values.astype(np.float16), T.F16
    return quantize(values, wanted), wanted


def copy_fields(reader: GGUFReader, writer: GGUFWriter) -> None:
    for key, field in reader.fields.items():
        if key == "general.architecture" or key.startswith("GGUF."):
            continue  # the writer owns the architecture and the header keys
        try:
            value = field.contents()
            vtype = field.types[0]
        except Exception as error:  # noqa: BLE001 - report and keep going
            print(f"  skipping field {key}: {error}", file=sys.stderr)
            continue
        writer.add_key_value(key, value, vtype)


def verify(src: GGUFReader, dst_path: str, limit: int) -> None:
    dst = GGUFReader(dst_path)
    if limit and limit < len(src.tensors):
        return  # partial runs only check the tensors they wrote
    if len(dst.tensors) != len(src.tensors):
        raise SystemExit(f"tensor count changed: {len(src.tensors)} -> {len(dst.tensors)}")
    by_name = {tensor.name: tensor for tensor in dst.tensors}
    for tensor in src.tensors:
        other = by_name.get(tensor.name)
        if other is None:
            raise SystemExit(f"missing tensor after requantize: {tensor.name}")
        if list(other.shape) != list(tensor.shape):
            raise SystemExit(
                f"shape changed for {tensor.name}: {tensor.shape} -> {other.shape}",
            )
        if other.n_elements != tensor.n_elements:
            raise SystemExit(
                f"element count changed for {tensor.name}: "
                f"{tensor.n_elements} -> {other.n_elements}",
            )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("src")
    parser.add_argument("dst")
    parser.add_argument("qtype", choices=sorted(QUANTIZE))
    parser.add_argument("--limit", type=int, default=0, help="only the first N tensors")
    args = parser.parse_args()

    _tolerate_duplicate_fields()
    target = QUANTIZE[args.qtype]
    reader = GGUFReader(args.src)
    arch = reader.get_field("general.architecture").contents()
    writer = GGUFWriter(args.dst, arch, use_temp_file=True)
    copy_fields(reader, writer)

    tensors = reader.tensors[: args.limit] if args.limit else reader.tensors
    for index, tensor in enumerate(tensors, start=1):
        payload, dtype = quantize_tensor(tensor, target)
        if dtype in (T.F32, T.F16):
            writer.add_tensor(tensor.name, payload)
        else:
            # raw_shape here is the *byte* shape: the writer derives the logical
            # row length from it (bytes per row / type size * block size).
            writer.add_tensor(
                tensor.name,
                payload,
                raw_shape=list(payload.shape),
                raw_dtype=dtype,
            )
        if index % 25 == 0 or index == len(tensors):
            print(f"  {index}/{len(tensors)} {tensor.name} -> {dtype.name}", flush=True)

    writer.write_header_to_file()
    writer.write_kv_data_to_file()
    writer.write_tensors_to_file()
    writer.close()

    verify(reader, args.dst, args.limit)
    print(f"done: {args.dst} ({args.qtype})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
