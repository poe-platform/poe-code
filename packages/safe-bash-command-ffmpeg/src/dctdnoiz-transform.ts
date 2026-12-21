/*
 * DCT factorization from FFmpeg 7.0.2 libavfilter/vf_dctdnoiz.c.
 * Copyright (c) 2013-2014 Clément Bœsch
 * SPDX-License-Identifier: LGPL-2.1-or-later
 * See ../LICENSE for the license text.
 * Based on Plonka & Tasche, DOI: 10.1016/j.laa.2004.07.015.
 * Each arithmetic operation retains the reference's float32 rounding.
 */
const f = Math.fround;

export function fdct8(src: Float32Array, dst: Float32Array,
  srcOffset: number, dstOffset: number, src_stridea: number, src_strideb: number,
  dst_stridea: number, dst_strideb: number) {
  for (let i = 0; i < 8; i++) {
    const x00 = f(src[srcOffset + 0 * src_stridea]! + src[srcOffset + 7 * src_stridea]!);
    const x01 = f(src[srcOffset + 1 * src_stridea]! + src[srcOffset + 6 * src_stridea]!);
    const x02 = f(src[srcOffset + 2 * src_stridea]! + src[srcOffset + 5 * src_stridea]!);
    const x03 = f(src[srcOffset + 3 * src_stridea]! + src[srcOffset + 4 * src_stridea]!);
    const x04 = f(src[srcOffset + 0 * src_stridea]! - src[srcOffset + 7 * src_stridea]!);
    const x05 = f(src[srcOffset + 1 * src_stridea]! - src[srcOffset + 6 * src_stridea]!);
    const x06 = f(src[srcOffset + 2 * src_stridea]! - src[srcOffset + 5 * src_stridea]!);
    const x07 = f(src[srcOffset + 3 * src_stridea]! - src[srcOffset + 4 * src_stridea]!);
    const x08 = f(x00 + x03);
    const x09 = f(x01 + x02);
    const x0a = f(x00 - x03);
    const x0b = f(x01 - x02);
    const x0c = f(f(f(1.38703984532215) * x04) + f(f(0.275899379282943) * x07));
    const x0d = f(f(f(1.17587560241936) * x05) + f(f(0.785694958387102) * x06));
    const x0e = f(f(-f(0.785694958387102) * x05) + f(f(1.17587560241936) * x06));
    const x0f = f(f(f(0.275899379282943) * x04) - f(f(1.38703984532215) * x07));
    const x10 = f(f(0.353553390593274) * f(x0c - x0d));
    const x11 = f(f(0.353553390593274) * f(x0e - x0f));
    dst[dstOffset + 0 * dst_stridea] = f(f(0.353553390593274) * f(x08 + x09));
    dst[dstOffset + 1 * dst_stridea] = f(f(0.353553390593274) * f(x0c + x0d));
    dst[dstOffset + 2 * dst_stridea] = f(f(f(0.461939766255643) * x0a) + f(f(0.191341716182545) * x0b));
    dst[dstOffset + 3 * dst_stridea] = f(f(0.707106781186547) * f(x10 - x11));
    dst[dstOffset + 4 * dst_stridea] = f(f(0.353553390593274) * f(x08 - x09));
    dst[dstOffset + 5 * dst_stridea] = f(f(0.707106781186547) * f(x10 + x11));
    dst[dstOffset + 6 * dst_stridea] = f(f(f(0.191341716182545) * x0a) - f(f(0.461939766255643) * x0b));
    dst[dstOffset + 7 * dst_stridea] = f(f(0.353553390593274) * f(x0e + x0f));
    dstOffset += dst_strideb;
    srcOffset += src_strideb;
  }
}

export function idct8(src: Float32Array, dst: Float32Array,
  srcOffset: number, dstOffset: number, src_stridea: number, src_strideb: number,
  dst_stridea: number, dst_strideb: number, add: boolean) {
  for (let i = 0; i < 8; i++) {
    const x00 = f(f(1.4142135623731) * src[srcOffset + 0 * src_stridea]!);
    const x01 = f(f(f(1.38703984532215) * src[srcOffset + 1 * src_stridea]!) + f(f(0.275899379282943) * src[srcOffset + 7 * src_stridea]!));
    const x02 = f(f(f(1.30656296487638) * src[srcOffset + 2 * src_stridea]!) + f(f(0.541196100146197) * src[srcOffset + 6 * src_stridea]!));
    const x03 = f(f(f(1.17587560241936) * src[srcOffset + 3 * src_stridea]!) + f(f(0.785694958387102) * src[srcOffset + 5 * src_stridea]!));
    const x04 = f(f(1.4142135623731) * src[srcOffset + 4 * src_stridea]!);
    const x05 = f(f(-f(0.785694958387102) * src[srcOffset + 3 * src_stridea]!) + f(f(1.17587560241936) * src[srcOffset + 5 * src_stridea]!));
    const x06 = f(f(f(0.541196100146197) * src[srcOffset + 2 * src_stridea]!) - f(f(1.30656296487638) * src[srcOffset + 6 * src_stridea]!));
    const x07 = f(f(-f(0.275899379282943) * src[srcOffset + 1 * src_stridea]!) + f(f(1.38703984532215) * src[srcOffset + 7 * src_stridea]!));
    const x09 = f(x00 + x04);
    const x0a = f(x01 + x03);
    const x0b = f(f(1.4142135623731) * x02);
    const x0c = f(x00 - x04);
    const x0d = f(x01 - x03);
    const x0e = f(f(0.353553390593274) * f(x09 - x0b));
    const x0f = f(f(0.353553390593274) * f(x0c + x0d));
    const x10 = f(f(0.353553390593274) * f(x0c - x0d));
    const x11 = f(f(1.4142135623731) * x06);
    const x12 = f(x05 + x07);
    const x13 = f(x05 - x07);
    const x14 = f(f(0.353553390593274) * f(x11 + x12));
    const x15 = f(f(0.353553390593274) * f(x11 - x12));
    const x16 = f(f(0.5) * x13);
    dst[dstOffset + 0 * dst_stridea] = f(f((add ? dst[dstOffset + 0 * dst_stridea]! : 0) + f(f(0.25) * f(x09 + x0b))) + f(f(0.353553390593274) * x0a));
    dst[dstOffset + 1 * dst_stridea] = f((add ? dst[dstOffset + 1 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x0f + x15)));
    dst[dstOffset + 2 * dst_stridea] = f((add ? dst[dstOffset + 2 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x0f - x15)));
    dst[dstOffset + 3 * dst_stridea] = f((add ? dst[dstOffset + 3 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x0e + x16)));
    dst[dstOffset + 4 * dst_stridea] = f((add ? dst[dstOffset + 4 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x0e - x16)));
    dst[dstOffset + 5 * dst_stridea] = f((add ? dst[dstOffset + 5 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x10 - x14)));
    dst[dstOffset + 6 * dst_stridea] = f((add ? dst[dstOffset + 6 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x10 + x14)));
    dst[dstOffset + 7 * dst_stridea] = f(f((add ? dst[dstOffset + 7 * dst_stridea]! : 0) + f(f(0.25) * f(x09 + x0b))) - f(f(0.353553390593274) * x0a));
    dstOffset += dst_strideb;
    srcOffset += src_strideb;
  }
}

export function fdct16(src: Float32Array, dst: Float32Array,
  srcOffset: number, dstOffset: number, src_stridea: number, src_strideb: number,
  dst_stridea: number, dst_strideb: number) {
  for (let i = 0; i < 16; i++) {
    const x00 = f(src[srcOffset + 0 * src_stridea]! + src[srcOffset + 15 * src_stridea]!);
    const x01 = f(src[srcOffset + 1 * src_stridea]! + src[srcOffset + 14 * src_stridea]!);
    const x02 = f(src[srcOffset + 2 * src_stridea]! + src[srcOffset + 13 * src_stridea]!);
    const x03 = f(src[srcOffset + 3 * src_stridea]! + src[srcOffset + 12 * src_stridea]!);
    const x04 = f(src[srcOffset + 4 * src_stridea]! + src[srcOffset + 11 * src_stridea]!);
    const x05 = f(src[srcOffset + 5 * src_stridea]! + src[srcOffset + 10 * src_stridea]!);
    const x06 = f(src[srcOffset + 6 * src_stridea]! + src[srcOffset + 9 * src_stridea]!);
    const x07 = f(src[srcOffset + 7 * src_stridea]! + src[srcOffset + 8 * src_stridea]!);
    const x08 = f(src[srcOffset + 0 * src_stridea]! - src[srcOffset + 15 * src_stridea]!);
    const x09 = f(src[srcOffset + 1 * src_stridea]! - src[srcOffset + 14 * src_stridea]!);
    const x0a = f(src[srcOffset + 2 * src_stridea]! - src[srcOffset + 13 * src_stridea]!);
    const x0b = f(src[srcOffset + 3 * src_stridea]! - src[srcOffset + 12 * src_stridea]!);
    const x0c = f(src[srcOffset + 4 * src_stridea]! - src[srcOffset + 11 * src_stridea]!);
    const x0d = f(src[srcOffset + 5 * src_stridea]! - src[srcOffset + 10 * src_stridea]!);
    const x0e = f(src[srcOffset + 6 * src_stridea]! - src[srcOffset + 9 * src_stridea]!);
    const x0f = f(src[srcOffset + 7 * src_stridea]! - src[srcOffset + 8 * src_stridea]!);
    const x10 = f(x00 + x07);
    const x11 = f(x01 + x06);
    const x12 = f(x02 + x05);
    const x13 = f(x03 + x04);
    const x14 = f(x00 - x07);
    const x15 = f(x01 - x06);
    const x16 = f(x02 - x05);
    const x17 = f(x03 - x04);
    const x18 = f(x10 + x13);
    const x19 = f(x11 + x12);
    const x1a = f(x10 - x13);
    const x1b = f(x11 - x12);
    const x1c = f(f(f(1.38703984532215) * x14) + f(f(0.275899379282943) * x17));
    const x1d = f(f(f(1.17587560241936) * x15) + f(f(0.785694958387102) * x16));
    const x1e = f(f(-f(0.785694958387102) * x15) + f(f(1.17587560241936) * x16));
    const x1f = f(f(f(0.275899379282943) * x14) - f(f(1.38703984532215) * x17));
    const x20 = f(f(0.25) * f(x1c - x1d));
    const x21 = f(f(0.25) * f(x1e - x1f));
    const x22 = f(f(f(1.40740373752638) * x08) + f(f(0.138617169199091) * x0f));
    const x23 = f(f(f(1.35331800117435) * x09) + f(f(0.410524527522357) * x0e));
    const x24 = f(f(f(1.24722501298667) * x0a) + f(f(0.666655658477747) * x0d));
    const x25 = f(f(f(1.09320186700176) * x0b) + f(f(0.897167586342636) * x0c));
    const x26 = f(f(-f(0.897167586342636) * x0b) + f(f(1.09320186700176) * x0c));
    const x27 = f(f(f(0.666655658477747) * x0a) - f(f(1.24722501298667) * x0d));
    const x28 = f(f(-f(0.410524527522357) * x09) + f(f(1.35331800117435) * x0e));
    const x29 = f(f(f(0.138617169199091) * x08) - f(f(1.40740373752638) * x0f));
    const x2a = f(x22 + x25);
    const x2b = f(x23 + x24);
    const x2c = f(x22 - x25);
    const x2d = f(x23 - x24);
    const x2e = f(f(0.25) * f(x2a - x2b));
    const x2f = f(f(f(0.326640741219094) * x2c) + f(f(0.135299025036549) * x2d));
    const x30 = f(f(f(0.135299025036549) * x2c) - f(f(0.326640741219094) * x2d));
    const x31 = f(x26 + x29);
    const x32 = f(x27 + x28);
    const x33 = f(x26 - x29);
    const x34 = f(x27 - x28);
    const x35 = f(f(0.25) * f(x31 - x32));
    const x36 = f(f(f(0.326640741219094) * x33) + f(f(0.135299025036549) * x34));
    const x37 = f(f(f(0.135299025036549) * x33) - f(f(0.326640741219094) * x34));
    dst[dstOffset + 0 * dst_stridea] = f(f(0.25) * f(x18 + x19));
    dst[dstOffset + 1 * dst_stridea] = f(f(0.25) * f(x2a + x2b));
    dst[dstOffset + 2 * dst_stridea] = f(f(0.25) * f(x1c + x1d));
    dst[dstOffset + 3 * dst_stridea] = f(f(0.707106781186547) * f(x2f - x37));
    dst[dstOffset + 4 * dst_stridea] = f(f(f(0.326640741219094) * x1a) + f(f(0.135299025036549) * x1b));
    dst[dstOffset + 5 * dst_stridea] = f(f(0.707106781186547) * f(x2f + x37));
    dst[dstOffset + 6 * dst_stridea] = f(f(0.707106781186547) * f(x20 - x21));
    dst[dstOffset + 7 * dst_stridea] = f(f(0.707106781186547) * f(x2e + x35));
    dst[dstOffset + 8 * dst_stridea] = f(f(0.25) * f(x18 - x19));
    dst[dstOffset + 9 * dst_stridea] = f(f(0.707106781186547) * f(x2e - x35));
    dst[dstOffset + 10 * dst_stridea] = f(f(0.707106781186547) * f(x20 + x21));
    dst[dstOffset + 11 * dst_stridea] = f(f(0.707106781186547) * f(x30 - x36));
    dst[dstOffset + 12 * dst_stridea] = f(f(f(0.135299025036549) * x1a) - f(f(0.326640741219094) * x1b));
    dst[dstOffset + 13 * dst_stridea] = f(f(0.707106781186547) * f(x30 + x36));
    dst[dstOffset + 14 * dst_stridea] = f(f(0.25) * f(x1e + x1f));
    dst[dstOffset + 15 * dst_stridea] = f(f(0.25) * f(x31 + x32));
    dstOffset += dst_strideb;
    srcOffset += src_strideb;
  }
}

export function idct16(src: Float32Array, dst: Float32Array,
  srcOffset: number, dstOffset: number, src_stridea: number, src_strideb: number,
  dst_stridea: number, dst_strideb: number, add: boolean) {
  for (let i = 0; i < 16; i++) {
    const x00 = f(f(1.4142135623731) * src[srcOffset + 0 * src_stridea]!);
    const x01 = f(f(f(1.40740373752638) * src[srcOffset + 1 * src_stridea]!) + f(f(0.138617169199091) * src[srcOffset + 15 * src_stridea]!));
    const x02 = f(f(f(1.38703984532215) * src[srcOffset + 2 * src_stridea]!) + f(f(0.275899379282943) * src[srcOffset + 14 * src_stridea]!));
    const x03 = f(f(f(1.35331800117435) * src[srcOffset + 3 * src_stridea]!) + f(f(0.410524527522357) * src[srcOffset + 13 * src_stridea]!));
    const x04 = f(f(f(1.30656296487638) * src[srcOffset + 4 * src_stridea]!) + f(f(0.541196100146197) * src[srcOffset + 12 * src_stridea]!));
    const x05 = f(f(f(1.24722501298667) * src[srcOffset + 5 * src_stridea]!) + f(f(0.666655658477747) * src[srcOffset + 11 * src_stridea]!));
    const x06 = f(f(f(1.17587560241936) * src[srcOffset + 6 * src_stridea]!) + f(f(0.785694958387102) * src[srcOffset + 10 * src_stridea]!));
    const x07 = f(f(f(1.09320186700176) * src[srcOffset + 7 * src_stridea]!) + f(f(0.897167586342636) * src[srcOffset + 9 * src_stridea]!));
    const x08 = f(f(1.4142135623731) * src[srcOffset + 8 * src_stridea]!);
    const x09 = f(f(-f(0.897167586342636) * src[srcOffset + 7 * src_stridea]!) + f(f(1.09320186700176) * src[srcOffset + 9 * src_stridea]!));
    const x0a = f(f(f(0.785694958387102) * src[srcOffset + 6 * src_stridea]!) - f(f(1.17587560241936) * src[srcOffset + 10 * src_stridea]!));
    const x0b = f(f(-f(0.666655658477747) * src[srcOffset + 5 * src_stridea]!) + f(f(1.24722501298667) * src[srcOffset + 11 * src_stridea]!));
    const x0c = f(f(f(0.541196100146197) * src[srcOffset + 4 * src_stridea]!) - f(f(1.30656296487638) * src[srcOffset + 12 * src_stridea]!));
    const x0d = f(f(-f(0.410524527522357) * src[srcOffset + 3 * src_stridea]!) + f(f(1.35331800117435) * src[srcOffset + 13 * src_stridea]!));
    const x0e = f(f(f(0.275899379282943) * src[srcOffset + 2 * src_stridea]!) - f(f(1.38703984532215) * src[srcOffset + 14 * src_stridea]!));
    const x0f = f(f(-f(0.138617169199091) * src[srcOffset + 1 * src_stridea]!) + f(f(1.40740373752638) * src[srcOffset + 15 * src_stridea]!));
    const x12 = f(x00 + x08);
    const x13 = f(x01 + x07);
    const x14 = f(x02 + x06);
    const x15 = f(x03 + x05);
    const x16 = f(f(1.4142135623731) * x04);
    const x17 = f(x00 - x08);
    const x18 = f(x01 - x07);
    const x19 = f(x02 - x06);
    const x1a = f(x03 - x05);
    const x1d = f(x12 + x16);
    const x1e = f(x13 + x15);
    const x1f = f(f(1.4142135623731) * x14);
    const x20 = f(x12 - x16);
    const x21 = f(x13 - x15);
    const x22 = f(f(0.25) * f(x1d - x1f));
    const x23 = f(f(0.25) * f(x20 + x21));
    const x24 = f(f(0.25) * f(x20 - x21));
    const x25 = f(f(1.4142135623731) * x17);
    const x26 = f(f(f(1.30656296487638) * x18) + f(f(0.541196100146197) * x1a));
    const x27 = f(f(1.4142135623731) * x19);
    const x28 = f(f(-f(0.541196100146197) * x18) + f(f(1.30656296487638) * x1a));
    const x29 = f(f(f(0.176776695296637) * f(x25 + x27)) + f(f(0.25) * x26));
    const x2a = f(f(0.25) * f(x25 - x27));
    const x2b = f(f(f(0.176776695296637) * f(x25 + x27)) - f(f(0.25) * x26));
    const x2c = f(f(0.353553390593274) * x28);
    const x1b = f(f(0.707106781186547) * f(x2a - x2c));
    const x1c = f(f(0.707106781186547) * f(x2a + x2c));
    const x2d = f(f(1.4142135623731) * x0c);
    const x2e = f(x0b + x0d);
    const x2f = f(x0a + x0e);
    const x30 = f(x09 + x0f);
    const x31 = f(x09 - x0f);
    const x32 = f(x0a - x0e);
    const x33 = f(x0b - x0d);
    const x37 = f(f(1.4142135623731) * x2d);
    const x38 = f(f(f(1.30656296487638) * x2e) + f(f(0.541196100146197) * x30));
    const x39 = f(f(1.4142135623731) * x2f);
    const x3a = f(f(-f(0.541196100146197) * x2e) + f(f(1.30656296487638) * x30));
    const x3b = f(f(f(0.176776695296637) * f(x37 + x39)) + f(f(0.25) * x38));
    const x3c = f(f(0.25) * f(x37 - x39));
    const x3d = f(f(f(0.176776695296637) * f(x37 + x39)) - f(f(0.25) * x38));
    const x3e = f(f(0.353553390593274) * x3a);
    const x34 = f(f(0.707106781186547) * f(x3c - x3e));
    const x35 = f(f(0.707106781186547) * f(x3c + x3e));
    const x3f = f(f(1.4142135623731) * x32);
    const x40 = f(x31 + x33);
    const x41 = f(x31 - x33);
    const x42 = f(f(0.25) * f(x3f + x40));
    const x43 = f(f(0.25) * f(x3f - x40));
    const x44 = f(f(0.353553390593274) * x41);
    dst[dstOffset + 0 * dst_stridea] = f(f((add ? dst[dstOffset + 0 * dst_stridea]! : 0) + f(f(0.176776695296637) * f(x1d + x1f))) + f(f(0.25) * x1e));
    dst[dstOffset + 1 * dst_stridea] = f((add ? dst[dstOffset + 1 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x29 + x3d)));
    dst[dstOffset + 2 * dst_stridea] = f((add ? dst[dstOffset + 2 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x29 - x3d)));
    dst[dstOffset + 3 * dst_stridea] = f((add ? dst[dstOffset + 3 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x23 - x43)));
    dst[dstOffset + 4 * dst_stridea] = f((add ? dst[dstOffset + 4 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x23 + x43)));
    dst[dstOffset + 5 * dst_stridea] = f((add ? dst[dstOffset + 5 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x1b - x35)));
    dst[dstOffset + 6 * dst_stridea] = f((add ? dst[dstOffset + 6 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x1b + x35)));
    dst[dstOffset + 7 * dst_stridea] = f((add ? dst[dstOffset + 7 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x22 + x44)));
    dst[dstOffset + 8 * dst_stridea] = f((add ? dst[dstOffset + 8 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x22 - x44)));
    dst[dstOffset + 9 * dst_stridea] = f((add ? dst[dstOffset + 9 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x1c + x34)));
    dst[dstOffset + 10 * dst_stridea] = f((add ? dst[dstOffset + 10 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x1c - x34)));
    dst[dstOffset + 11 * dst_stridea] = f((add ? dst[dstOffset + 11 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x24 + x42)));
    dst[dstOffset + 12 * dst_stridea] = f((add ? dst[dstOffset + 12 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x24 - x42)));
    dst[dstOffset + 13 * dst_stridea] = f((add ? dst[dstOffset + 13 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x2b - x3b)));
    dst[dstOffset + 14 * dst_stridea] = f((add ? dst[dstOffset + 14 * dst_stridea]! : 0) + f(f(0.707106781186547) * f(x2b + x3b)));
    dst[dstOffset + 15 * dst_stridea] = f(f((add ? dst[dstOffset + 15 * dst_stridea]! : 0) + f(f(0.176776695296637) * f(x1d + x1f))) - f(f(0.25) * x1e));
    dstOffset += dst_strideb;
    srcOffset += src_strideb;
  }
}
