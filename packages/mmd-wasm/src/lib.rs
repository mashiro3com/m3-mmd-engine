//! MMD ソルバ(ボーン/IK/付与/VMD サンプリング)。
//! wasm-bindgen は使わず、線形メモリ上の生ポインタ + extern "C" で TS と連携する。

/// 動作確認用: f32 配列の総和(SIMD 経路の確認)。
///
/// # Safety
/// `ptr` は `len` 個の f32 を指す有効なポインタであること。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sum_f32(ptr: *const f32, len: usize) -> f32 {
    let s = unsafe { core::slice::from_raw_parts(ptr, len) };
    s.iter().sum()
}

/// TS 側が書き込むバッファを確保する。
#[unsafe(no_mangle)]
pub extern "C" fn alloc(size: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(size);
    let p = v.as_mut_ptr();
    core::mem::forget(v);
    p
}

/// `alloc` で確保した領域を解放する。
///
/// # Safety
/// `ptr`/`size` は `alloc` に渡した値と一致すること。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, size: usize) {
    drop(unsafe { Vec::from_raw_parts(ptr, 0, size) });
}
