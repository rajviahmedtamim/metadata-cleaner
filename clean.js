// Lossless metadata removal: pixels, audio and video frames are never re-encoded.
(function (root) {
  const latin1 = new TextDecoder("latin1");
  const str = (b, s, e) => latin1.decode(b.subarray(s, e));
  const bad = () => { throw new Error("File looks damaged or incomplete"); };

  function join(parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  }

  // Keep only the rotation flag, so portrait photos do not turn sideways.
  function orientationOf(seg) {
    if (str(seg, 4, 10) !== "Exif\0\0") return 0;
    const v = new DataView(seg.buffer, seg.byteOffset + 10, seg.length - 10);
    try {
      const le = v.getUint16(0) === 0x4949;
      const ifd = v.getUint32(4, le);
      for (let i = 0; i < v.getUint16(ifd, le); i++) {
        const e = ifd + 2 + i * 12;
        if (v.getUint16(e, le) === 0x0112) return v.getUint16(e + 8, le);
      }
    } catch (_) {}
    return 0;
  }
  const orientationSegment = (o) => new Uint8Array([
    0xff, 0xe1, 0, 34, 69, 120, 105, 102, 0, 0, 77, 77, 0, 42, 0, 0, 0, 8,
    0, 1, 1, 18, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0]);

  function jpeg(b) {
    const parts = [b.subarray(0, 2)];
    let i = 2, orientation = 0, insertAt = 1;
    while (i + 1 < b.length) {
      if (b[i] !== 0xff) bad();
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0xd9) { // end of image; anything appended after it is dropped
        parts.push(b.subarray(i, i + 2));
        if (orientation > 1 && orientation <= 8) parts.splice(insertAt, 0, orientationSegment(orientation));
        return join(parts);
      }
      const len = (b[i + 2] << 8) | b[i + 3];
      let end = i + 2 + len;
      if (len < 2 || end > b.length) bad();
      const seg = b.subarray(i, end);
      if (m === 0xe1) orientation = orientation || orientationOf(seg);
      const isIcc = m === 0xe2 && str(seg, 4, 15) === "ICC_PROFILE";
      const drop = m === 0xfe || (m >= 0xe1 && m <= 0xef && m !== 0xee && !isIcc);
      if (m === 0xda) { // include the compressed data that follows a scan header
        while (end + 1 < b.length && !(b[end] === 0xff && b[end + 1] !== 0 && !(b[end + 1] >= 0xd0 && b[end + 1] <= 0xd7))) end++;
        parts.push(b.subarray(i, end));
      } else if (!drop) {
        parts.push(seg);
        if (m === 0xe0) insertAt = parts.length;
      }
      i = end;
    }
    bad();
  }

  function png(b) {
    const v = new DataView(b.buffer, b.byteOffset, b.length);
    const parts = [b.subarray(0, 8)];
    for (let i = 8; i + 12 <= b.length;) {
      const end = i + 12 + v.getUint32(i);
      if (end > b.length) bad();
      const type = str(b, i + 4, i + 8);
      if (!["tEXt", "zTXt", "iTXt", "eXIf", "tIME", "caBX"].includes(type)) parts.push(b.subarray(i, end));
      if (type === "IEND") return join(parts);
      i = end;
    }
    bad();
  }

  function webp(b) {
    const v = new DataView(b.buffer, b.byteOffset, b.length);
    const parts = [b.slice(0, 12)];
    for (let i = 12; i + 8 <= b.length;) {
      const size = v.getUint32(i + 4, true);
      const end = i + 8 + size + (size & 1);
      if (i + 8 + size > b.length) bad();
      const type = str(b, i, i + 4);
      if (type !== "C2PA" && type !== "EXIF" && type !== "XMP ") {
        const chunk = b.slice(i, end);
        if (type === "VP8X") chunk[8] &= ~0x0c;
        parts.push(chunk);
      }
      i = end;
    }
    const out = join(parts);
    new DataView(out.buffer).setUint32(4, out.length - 8, true);
    return out;
  }

  // MP4/MOV: metadata boxes become blank "free" boxes of the same size,
  // so the positions of the video and audio data do not move.
  function video(input) {
    const b = input.slice();
    const v = new DataView(b.buffer);
    let sawMoov = false;
    function walk(start, stop) {
      for (let i = start; i + 8 <= stop;) {
        let size = v.getUint32(i), head = 8;
        if (size === 1) { size = Number(v.getBigUint64(i + 8)); head = 16; }
        else if (size === 0) size = stop - i;
        if (size < head || i + size > stop) bad();
        const type = str(b, i + 4, i + 8), body = i + head, end = i + size;
        if (type === "moov") sawMoov = true;
        if (["udta", "meta", "uuid"].includes(type)) {
          b.set([102, 114, 101, 101], i + 4);
          b.fill(0, body, end);
        } else if (["moov", "trak", "mdia", "moof", "traf"].includes(type)) {
          walk(body, end);
        } else if (["mvhd", "tkhd", "mdhd"].includes(type)) {
          b.fill(0, body + 4, body + 4 + (b[body] === 1 ? 16 : 8)); // created/modified dates
        }
        i = end;
      }
    }
    walk(0, b.length);
    if (!sawMoov) bad();
    return b;
  }

  function clean(b) {
    if (b[0] === 0xff && b[1] === 0xd8) return { data: jpeg(b), ext: "jpg", mime: "image/jpeg" };
    if (b[0] === 0x89 && str(b, 1, 4) === "PNG") return { data: png(b), ext: "png", mime: "image/png" };
    if (str(b, 0, 4) === "RIFF" && str(b, 8, 12) === "WEBP") return { data: webp(b), ext: "webp", mime: "image/webp" };
    const box = str(b, 4, 8), brand = str(b, 8, 12);
    if (["ftyp", "moov", "mdat", "wide"].includes(box) && !/^(heic|heix|mif1|avif)/.test(brand)) {
      const mov = box !== "ftyp" || brand === "qt  ";
      return { data: video(b), ext: mov ? "mov" : "mp4", mime: mov ? "video/quicktime" : "video/mp4" };
    }
    throw new Error("Unsupported type (use JPG, PNG, WebP, MP4 or MOV)");
  }

  const table = Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });
  function crc32(d) {
    let c = 0xffffffff;
    for (let i = 0; i < d.length; i++) c = table[(c ^ d[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  // Uncompressed ZIP (photos and videos are already compressed). Dates are fixed at 1980-01-01.
  function zip(files) {
    const enc = new TextEncoder(), local = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name), crc = crc32(f.data), n = f.data.length;
      const h = new DataView(new ArrayBuffer(30));
      [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x800, 2], [12, 0x21, 2], [14, crc, 4], [18, n, 4], [22, n, 4], [26, name.length, 2]]
        .forEach(([at, val, w]) => w === 4 ? h.setUint32(at, val, true) : h.setUint16(at, val, true));
      const c = new DataView(new ArrayBuffer(46));
      [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x800, 2], [14, 0x21, 2], [16, crc, 4], [20, n, 4], [24, n, 4], [28, name.length, 2], [42, offset, 4]]
        .forEach(([at, val, w]) => w === 4 ? c.setUint32(at, val, true) : c.setUint16(at, val, true));
      local.push(new Uint8Array(h.buffer), name, f.data);
      central.push(new Uint8Array(c.buffer), name);
      offset += 30 + name.length + n;
    }
    const size = central.reduce((s, p) => s + p.length, 0);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
    e.setUint32(12, size, true); e.setUint32(16, offset, true);
    return join([...local, ...central, new Uint8Array(e.buffer)]);
  }

  const api = { clean, zip };
  if (typeof module !== "undefined") module.exports = api; else root.Cleaner = api;
})(this);
