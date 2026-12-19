/**
 * UTF-8 文本读取小工具。
 *
 * 两个注意点：
 * 1. 运行时不一定有 TextDecoder，自己解。
 * 2. 单次 readArrayBuffer 读大文件会失败（code=202），按 4KB 分片读再拼。
 */
import file from '@system.file';

const PIECE = 4096;

function toBytes(raw) {
  return (raw && typeof raw.length === 'number') ? raw : new Uint8Array(raw);
}

export function bytesToStr(buf) {
  let s = '';
  let i = 0;
  const n = buf.length;
  while (i < n) {
    const c = buf[i++];
    if (c < 0x80) {
      s += String.fromCharCode(c);
    } else if (c < 0xE0) {
      const c2 = buf[i++] || 0;
      s += String.fromCharCode(((c & 31) << 6) | (c2 & 63));
    } else if (c < 0xF0) {
      const c2 = buf[i++] || 0;
      const c3 = buf[i++] || 0;
      s += String.fromCharCode(((c & 15) << 12) | ((c2 & 63) << 6) | (c3 & 63));
    } else {
      const c2 = buf[i++] || 0;
      const c3 = buf[i++] || 0;
      const c4 = buf[i++] || 0;
      let cp = ((c & 7) << 18) | ((c2 & 63) << 12) | ((c3 & 63) << 6) | (c4 & 63);
      cp -= 0x10000;
      s += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 1023));
    }
  }
  return s;
}

/**
 * 分片读完整个文件，回调解码后的字符串。
 * size <= 0 表示「读到读不动为止」，这样数据文件重新生成后不用同步常量。
 */
export function readUtf8(uri, size, cb) {
  const parts = [];
  let got = 0;
  let done = false;
  let lastShort = false;

  const finish = () => {
    if (done) { return; }
    done = true;
    let total = 0;
    for (let i = 0; i < parts.length; i++) { total += parts[i].length; }
    const all = new Uint8Array(total);
    let o = 0;
    for (let i = 0; i < parts.length; i++) { all.set(parts[i], o); o += parts[i].length; }
    cb(bytesToStr(all));
  };

  const step = () => {
    if (size > 0 && got >= size) { finish(); return; }
    if (size <= 0 && got > 0 && lastShort) { finish(); return; }
    const len = (size > 0) ? Math.min(PIECE, size - got) : PIECE;
    try {
      file.readArrayBuffer({
        uri: uri,
        position: got,
        length: len,
        success: (data) => {
          const b = toBytes(data.buffer);
          parts.push(b);
          got += len;
          lastShort = b.length < len;
          step();
        },
        fail: (d, code) => {
          if (got > 0) { finish(); return; }
          console.error('背词：读文件失败 code=' + code + ' pos=' + got);
          finish();
        }
      });
    } catch (e) {
      console.error('背词：读文件异常 ' + e);
      finish();
    }
  };
  step();
}
