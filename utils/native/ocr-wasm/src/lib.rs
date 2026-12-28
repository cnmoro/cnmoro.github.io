//! C ABI around faster-indra for a Web Worker.
use faster_indra::{imgproc::Gray, Engine, Options};
use std::sync::OnceLock;

fn engine() -> &'static Engine {
    static E: OnceLock<Engine> = OnceLock::new();
    E.get_or_init(Engine::new)
}

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()) as *mut u8
}

#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)));
}

#[no_mangle]
pub extern "C" fn init() {
    engine();
}

static mut OUT: Vec<u8> = Vec::new();

/// OCR of an 8-bit gray image. Returns the length of a JSON result; read it at `result_ptr`.
#[no_mangle]
pub unsafe extern "C" fn ocr(ptr: *const u8, w: usize, h: usize) -> usize {
    let g = Gray { w, h, data: std::slice::from_raw_parts(ptr, w * h).to_vec() };
    let page = engine().ocr_owned(g, None, &Options::default());
    let out = &mut *std::ptr::addr_of_mut!(OUT);
    *out = page.to_json().to_string().into_bytes();
    out.len()
}

#[no_mangle]
pub unsafe extern "C" fn result_ptr() -> *const u8 {
    (*std::ptr::addr_of!(OUT)).as_ptr()
}
