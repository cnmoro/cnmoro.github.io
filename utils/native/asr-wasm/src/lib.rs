//! C ABI around faster-tinyasr for a Web Worker: a live stream (microphone) or a transcriber (files).
use faster_tinyasr::{Asr, Event, Lang, Segment, Stream, StreamConfig, Transcriber};

enum Job {
    Live(Stream),
    File(Transcriber),
}

static mut JOB: Option<Job> = None;
static mut OUT: Vec<u8> = Vec::new();

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    // f32 samples: keep the alignment of u32
    Box::into_raw(vec![0u32; len.div_ceil(4)].into_boxed_slice()) as *mut u8
}

#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr as *mut u32, len.div_ceil(4))));
}

/// Start a recognition. lang: 0 English, 1 Portuguese. live != 0: microphone audio at `sample_rate`;
/// else a whole recording at 16 kHz (faster, final sentences only).
#[no_mangle]
pub unsafe extern "C" fn start(lang: u32, live: u32, sample_rate: u32) -> u32 {
    let asr = Asr::new(if lang == 0 { Lang::En } else { Lang::Pt });
    let job = if live != 0 {
        match asr.stream_with(StreamConfig { sample_rate, ..StreamConfig::default() }) {
            Ok(s) => Job::Live(s),
            Err(_) => return 1,
        }
    } else {
        Job::File(asr.transcriber())
    };
    *std::ptr::addr_of_mut!(JOB) = Some(job);
    0
}

fn json_str(s: &str, out: &mut String) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

unsafe fn put(events: Vec<Event>) -> usize {
    let mut s = String::from("[");
    for (i, e) in events.iter().enumerate() {
        let (kind, seg) = match e {
            Event::Partial(g) => ("partial", g),
            Event::Final(g) => ("final", g),
        };
        if i > 0 {
            s.push(',');
        }
        s.push_str(&format!("{{\"type\":\"{kind}\",\"start\":{:.2},\"end\":{:.2},\"text\":", seg.start(), seg.end()));
        json_str(&seg.text(), &mut s);
        // word times, for telling speakers apart within a sentence
        if matches!(e, Event::Final(_)) {
            s.push_str(",\"words\":[");
            for (j, w) in seg.words.iter().enumerate() {
                if j > 0 {
                    s.push(',');
                }
                s.push_str(&format!("{{\"start\":{:.2},\"end\":{:.2},\"text\":", w.start, w.end));
                json_str(&w.text, &mut s);
                s.push('}');
            }
            s.push(']');
        }
        s.push('}');
    }
    s.push(']');
    let out = &mut *std::ptr::addr_of_mut!(OUT);
    *out = s.into_bytes();
    out.len()
}

fn finals(segments: Vec<Segment>) -> Vec<Event> {
    segments.into_iter().map(Event::Final).collect()
}

/// Feed samples; returns the length of a JSON array of events, at `result_ptr`.
#[no_mangle]
pub unsafe extern "C" fn push(ptr: *const f32, samples: usize) -> usize {
    let pcm = std::slice::from_raw_parts(ptr, samples);
    put(match &mut *std::ptr::addr_of_mut!(JOB) {
        Some(Job::Live(s)) => s.push(pcm),
        Some(Job::File(t)) => finals(t.push(pcm)),
        None => Vec::new(),
    })
}

#[no_mangle]
pub unsafe extern "C" fn finish() -> usize {
    put(match (*std::ptr::addr_of_mut!(JOB)).take() {
        Some(Job::Live(mut s)) => s.finish(),
        Some(Job::File(mut t)) => finals(t.finish()),
        None => Vec::new(),
    })
}

#[no_mangle]
pub unsafe extern "C" fn result_ptr() -> *const u8 {
    (*std::ptr::addr_of!(OUT)).as_ptr()
}
