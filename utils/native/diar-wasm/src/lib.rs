//! C ABI around nemotron-diar for a Web Worker. The page writes the model file straight into a buffer given by
//! `model_alloc`, then streams audio; every call returns speaker probabilities, 8 per 10 ms.
use nemotron_diar::{Aligned, Config, Diarizer, Model};
use std::sync::Arc;

static mut BUFFER: Option<Aligned> = None;
static mut MODEL: Option<Arc<Model>> = None;
static mut STREAM: Option<Diarizer> = None;
static mut OUT: Vec<f32> = Vec::new();

/// Room for the model file; fill it, then call `model_load`.
#[no_mangle]
pub unsafe extern "C" fn model_alloc(len: usize) -> *mut u8 {
    let buffer = (*std::ptr::addr_of_mut!(BUFFER)).insert(Aligned::zeroed(len));
    buffer.bytes_mut().as_mut_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn model_load() -> u32 {
    let Some(buffer) = (*std::ptr::addr_of_mut!(BUFFER)).take() else { return 1 };
    match Model::parse(buffer) {
        Ok(model) => {
            *std::ptr::addr_of_mut!(MODEL) = Some(Arc::new(model));
            0
        }
        Err(e) => {
            eprintln!("{e}");
            1
        }
    }
}

/// preset: 0 balanced (2.5 s chunks), 1 efficient (5.6 s), 2 offline (30 s, for whole recordings). Long pauses
/// come out as rows of zeros without going through the model.
#[no_mangle]
pub unsafe extern "C" fn start(sample_rate: u32, preset: u32) -> u32 {
    let Some(model) = (*std::ptr::addr_of!(MODEL)).clone() else { return 1 };
    // long pauses are not run through the model: same labels, less work
    let config = match preset {
        0 => Config::BALANCED,
        1 => Config::EFFICIENT,
        _ => Config::OFFLINE,
    }
    .skipping_silence();
    // the old stream's buffers go before the new one's are made
    *std::ptr::addr_of_mut!(STREAM) = None;
    match Diarizer::new(model, config, sample_rate, 1) {
        Ok(d) => {
            *std::ptr::addr_of_mut!(STREAM) = Some(d);
            0
        }
        Err(e) => {
            eprintln!("{e}");
            1
        }
    }
}

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    // f32 samples: keep the alignment of u32
    Box::into_raw(vec![0u32; len.div_ceil(4)].into_boxed_slice()) as *mut u8
}

#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr as *mut u32, len.div_ceil(4))));
}

unsafe fn put(probs: Vec<f32>) -> usize {
    let out = &mut *std::ptr::addr_of_mut!(OUT);
    *out = probs;
    out.len()
}

/// Feed samples; returns how many probabilities became final (at `result_ptr`).
#[no_mangle]
pub unsafe extern "C" fn push(ptr: *const f32, samples: usize) -> usize {
    let pcm = std::slice::from_raw_parts(ptr, samples);
    match &mut *std::ptr::addr_of_mut!(STREAM) {
        Some(s) => put(s.push(pcm)),
        None => put(Vec::new()),
    }
}

#[no_mangle]
pub unsafe extern "C" fn finish() -> usize {
    match (*std::ptr::addr_of_mut!(STREAM)).take() {
        Some(mut s) => put(s.finish()),
        None => put(Vec::new()),
    }
}

#[no_mangle]
pub unsafe extern "C" fn result_ptr() -> *const f32 {
    (*std::ptr::addr_of!(OUT)).as_ptr()
}
