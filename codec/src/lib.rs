//! WebAssembly side of qr-file-transfer.
//!
//! The interface is plain numbers and pointers, so no binding generator is
//! needed. JavaScript copies inputs into memory from `mem_alloc` and reads
//! results back out of the exported memory. `src/lib/codec/codec.ts` is the only caller.

#![allow(clippy::missing_safety_doc)]

mod filter;
mod gf;
mod packet;
mod qr;

use packet::{HEADER, Header, SYMBOL};
use raptorq::{
    EncodingPacket, ObjectTransmissionInformation, PayloadId, SourceBlockDecoder,
    SourceBlockEncoder,
};
use std::alloc::{Layout, alloc, dealloc};
use std::slice;

fn layout(len: usize) -> Layout {
    Layout::from_size_align(len.max(1), 16).unwrap()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn mem_alloc(len: usize) -> *mut u8 {
    unsafe { alloc(layout(len)) }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn mem_free(ptr: *mut u8, len: usize) {
    unsafe { dealloc(ptr, layout(len)) }
}

#[unsafe(no_mangle)]
pub extern "C" fn symbol_size() -> usize {
    SYMBOL
}

#[unsafe(no_mangle)]
pub extern "C" fn header_size() -> usize {
    HEADER
}

#[unsafe(no_mangle)]
pub extern "C" fn qr_capacity(version: usize) -> usize {
    qr::capacity(version)
}

/// The whole container is one RaptorQ block. Splitting it would mean waiting for
/// the unluckiest block at the end of every transfer.
fn block_config(symbols: usize) -> ObjectTransmissionInformation {
    ObjectTransmissionInformation::new((symbols * SYMBOL) as u64, SYMBOL as u16, 1, 1, 8)
}

pub struct Sender {
    encoder: SourceBlockEncoder,
    source: Vec<u8>,
    symbols: u32,
    transfer_id: u32,
    length: u32,
    template: Option<(usize, qr::Template)>,
    packet: Vec<u8>,
}

impl Sender {
    pub fn new(container: &[u8], transfer_id: u32) -> Sender {
        let symbols = container.len().div_ceil(SYMBOL).max(1);
        let mut source = container.to_vec();
        source.resize(symbols * SYMBOL, 0);
        Sender {
            encoder: SourceBlockEncoder::new(0, &block_config(symbols), &source),
            source,
            symbols: symbols as u32,
            transfer_id,
            length: container.len() as u32,
            template: None,
            packet: Vec::new(),
        }
    }

    /// Writes `count` consecutive symbols starting at `esi`.
    fn write_symbols(&self, esi: u32, out: &mut [u8]) {
        let count = (out.len() / SYMBOL) as u32;
        let from_source = self.symbols.saturating_sub(esi).min(count);
        let split = from_source as usize * SYMBOL;
        if from_source > 0 {
            let start = esi as usize * SYMBOL;
            out[..split].copy_from_slice(&self.source[start..start + split]);
        }
        if from_source < count {
            let first = esi + from_source - self.symbols;
            let repair = self.encoder.repair_packets(first, count - from_source);
            for (chunk, symbol) in out[split..].chunks_exact_mut(SYMBOL).zip(repair) {
                chunk.copy_from_slice(symbol.data());
            }
        }
    }

    fn build_packet(&mut self, esi: u32, per_code: usize, grid: u8) {
        let mut packet = std::mem::take(&mut self.packet);
        packet.resize(HEADER + per_code * SYMBOL, 0);
        self.write_symbols(esi, &mut packet[HEADER..]);
        packet::seal(
            &mut packet,
            Header {
                grid,
                transfer_id: self.transfer_id,
                length: self.length,
                esi,
            },
        );
        self.packet = packet;
    }

    #[allow(clippy::too_many_arguments)]
    fn paint(
        &mut self,
        version: usize,
        esi: u32,
        per_code: usize,
        grid: u8,
        canvas: &mut [u32],
        stride: usize,
        left: usize,
        top: usize,
    ) {
        self.build_packet(esi, per_code, grid);
        if self.template.as_ref().is_none_or(|(v, _)| *v != version) {
            self.template = Some((version, qr::Template::new(version)));
        }
        let (_, template) = self.template.as_mut().unwrap();
        template.paint(&self.packet, canvas, stride, left, top);
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn sender_new(
    container: *const u8,
    len: usize,
    transfer_id: u32,
) -> *mut Sender {
    let container = unsafe { slice::from_raw_parts(container, len) };
    Box::into_raw(Box::new(Sender::new(container, transfer_id)))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn sender_free(sender: *mut Sender) {
    drop(unsafe { Box::from_raw(sender) });
}

/// Writes one packet without drawing it.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sender_packet(
    sender: *mut Sender,
    esi: u32,
    per_code: usize,
    grid: u32,
    out: *mut u8,
) {
    let sender = unsafe { &mut *sender };
    sender.build_packet(esi, per_code, grid as u8);
    let out = unsafe { slice::from_raw_parts_mut(out, sender.packet.len()) };
    out.copy_from_slice(&sender.packet);
}

/// Draws one QR code into an RGBA canvas that uses one pixel per module.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sender_paint(
    sender: *mut Sender,
    version: usize,
    esi: u32,
    per_code: usize,
    grid: u32,
    canvas: *mut u32,
    canvas_len: usize,
    stride: usize,
    left: usize,
    top: usize,
) {
    let canvas = unsafe { slice::from_raw_parts_mut(canvas, canvas_len) };
    unsafe { &mut *sender }.paint(
        version, esi, per_code, grid as u8, canvas, stride, left, top,
    );
}

/// Draws one QR code with any short payload, for example a web address.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn qr_paint(
    version: usize,
    payload: *const u8,
    len: usize,
    canvas: *mut u32,
) {
    let mut template = qr::Template::new(version);
    let side = qr::side(version);
    let canvas = unsafe { slice::from_raw_parts_mut(canvas, side * side) };
    template.paint(
        unsafe { slice::from_raw_parts(payload, len) },
        canvas,
        side,
        0,
        0,
    );
}

/// Sharpens a grayscale picture for the QR reader, see `filter`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn image_sharpen(
    input: *const u8,
    output: *mut u8,
    width: usize,
    height: usize,
    radius: usize,
) {
    let input = unsafe { slice::from_raw_parts(input, width * height) };
    let output = unsafe { slice::from_raw_parts_mut(output, width * height) };
    filter::sharpen(input, output, width, height, radius);
}

/// Checks a scanned packet in place. On success `out` receives the grid byte,
/// transfer id, container length and first ESI, and the payload is readable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn packet_open(packet: *mut u8, len: usize, out: *mut u32) -> u32 {
    let packet = unsafe { slice::from_raw_parts_mut(packet, len) };
    let Some(header) = packet::open(packet) else {
        return 0;
    };
    let out = unsafe { slice::from_raw_parts_mut(out, 4) };
    out.copy_from_slice(&[
        header.grid as u32,
        header.transfer_id,
        header.length,
        header.esi,
    ]);
    1
}

/// Rebuilds the container from any large enough set of distinct symbols.
/// Returns 0 when these symbols are not enough yet.
pub fn rebuild(length: usize, esis: &[u32], symbols: &[u8]) -> Option<Vec<u8>> {
    let count = length.div_ceil(SYMBOL).max(1);
    let block = count * SYMBOL;
    let mut decoder = SourceBlockDecoder::new(0, &block_config(count), block as u64);
    let packets = esis
        .iter()
        .zip(symbols.chunks_exact(SYMBOL))
        .map(|(&esi, symbol)| EncodingPacket::new(PayloadId::new(0, esi), symbol.to_vec()));
    let mut container = decoder.decode(packets)?;
    container.truncate(length);
    Some(container)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn receiver_rebuild(
    length: usize,
    esis: *const u32,
    symbols: *const u8,
    count: usize,
    out: *mut u8,
) -> u32 {
    let esis = unsafe { slice::from_raw_parts(esis, count) };
    let symbols = unsafe { slice::from_raw_parts(symbols, count * SYMBOL) };
    match rebuild(length, esis, symbols) {
        Some(container) => {
            unsafe { slice::from_raw_parts_mut(out, length) }.copy_from_slice(&container);
            1
        }
        None => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(len: usize) -> Vec<u8> {
        (0..len)
            .map(|i| (i as u32).wrapping_mul(2_654_435_761).to_le_bytes()[2])
            .collect()
    }

    /// Collects symbols from packets, skipping the ones `lost` selects.
    fn transfer(
        len: usize,
        start: u32,
        per_code: usize,
        extra: usize,
        lost: impl Fn(usize) -> bool,
    ) -> Option<Vec<u8>> {
        let data = sample(len);
        let mut sender = Sender::new(&data, 7);
        let needed = sender.symbols as usize + extra;
        let (mut esis, mut symbols) = (Vec::new(), Vec::new());
        let mut step = 0;
        while esis.len() < needed {
            sender.build_packet(start + (step * per_code) as u32, per_code, 0);
            if !lost(step) {
                let mut packet = sender.packet.clone();
                let header = packet::open(&mut packet).unwrap();
                for (i, symbol) in packet[HEADER..].chunks_exact(SYMBOL).enumerate() {
                    esis.push(header.esi + i as u32);
                    symbols.extend_from_slice(symbol);
                }
            }
            step += 1;
        }
        rebuild(len, &esis, &symbols).inspect(|result| assert!(*result == data))
    }

    #[test]
    fn small_containers_cross_from_source_to_repair_symbols() {
        for len in [1, 567, 568, 569, 5_000] {
            assert!(transfer(len, 0, 5, 2, |_| false).is_some(), "{len} bytes");
        }
    }

    #[test]
    fn half_of_all_packets_can_be_lost() {
        assert!(transfer(300_000, 0, 3, 2, |step| step % 2 == 0).is_some());
    }

    #[test]
    fn repair_symbols_alone_are_enough() {
        assert!(transfer(300_000, 9_000_000, 4, 2, |step| step % 7 == 3).is_some());
    }
}
