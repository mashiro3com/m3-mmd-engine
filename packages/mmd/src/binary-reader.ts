/** リトルエンディアンの順次読み取り。割り当てを避けるため DataView を直接使う。 */
export class BinaryReader {
  private readonly view: DataView;
  private readonly bytes_: Uint8Array;
  pos = 0;

  constructor(buffer: ArrayBuffer | ArrayBufferView) {
    if (ArrayBuffer.isView(buffer)) {
      this.view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      this.bytes_ = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    } else {
      this.view = new DataView(buffer);
      this.bytes_ = new Uint8Array(buffer);
    }
  }

  get length(): number {
    return this.bytes_.length;
  }
  get remaining(): number {
    return this.bytes_.length - this.pos;
  }

  u8(): number {
    const v = this.view.getUint8(this.pos);
    this.pos += 1;
    return v;
  }
  u32(): number {
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }
  /** 指定バイト数のコピーを返す。 */
  bytes(n: number): Uint8Array {
    const v = this.bytes_.slice(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }
  i8(): number {
    const v = this.view.getInt8(this.pos);
    this.pos += 1;
    return v;
  }
  u16(): number {
    const v = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }
  i16(): number {
    const v = this.view.getInt16(this.pos, true);
    this.pos += 2;
    return v;
  }
  i32(): number {
    const v = this.view.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }
  f32(): number {
    const v = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    return v;
  }

  /** 符号付きインデックス(サイズ 1/2/4)。-1 は「なし」。 */
  signedIndex(size: number): number {
    return size === 1 ? this.i8() : size === 2 ? this.i16() : this.i32();
  }
  /** 符号なしインデックス(頂点用。サイズ 4 のみ符号付き扱い)。 */
  unsignedIndex(size: number): number {
    return size === 1 ? this.u8() : size === 2 ? this.u16() : this.i32();
  }

  f32Array(out: Float32Array, offset: number, count: number): void {
    for (let i = 0; i < count; i++) out[offset + i] = this.f32();
  }

  skip(n: number): void {
    this.pos += n;
  }

  /** 指定バイト数をデコードして文字列にする。 */
  string(byteLength: number, decoder: TextDecoder): string {
    const s = decoder.decode(this.bytes_.subarray(this.pos, this.pos + byteLength));
    this.pos += byteLength;
    return s;
  }
}
