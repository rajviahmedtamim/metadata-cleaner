// Read-only report of private details. Run before cleaning, and again on the result.
(function (root) {
  const text = (b, s, e) => new TextDecoder("utf-8").decode(b.subarray(s, e));
  const clip = (s) => s.replace(/\0/g, " ").trim().slice(0, 80);

  function exif(t, found) {
    try {
      const v = new DataView(t.buffer, t.byteOffset, t.length);
      const le = v.getUint16(0) === 0x4949;
      const u16 = (o) => v.getUint16(o, le), u32 = (o) => v.getUint32(o, le);
      const entries = (at) => {
        const m = new Map();
        for (let i = 0; i < u16(at); i++) {
          const e = at + 2 + i * 12;
          m.set(u16(e), e);
        }
        return m;
      };
      const ascii = (e) => {
        const n = u32(e + 4), at = n > 4 ? u32(e + 8) : e + 8;
        return clip(text(t, at, at + n));
      };
      const main = entries(u32(4));
      const sub = main.has(0x8769) ? entries(u32(main.get(0x8769) + 8)) : new Map();
      const add = (map, tag, label) => { if (map.has(tag)) found.push({ label, value: ascii(map.get(tag)) }); };
      add(main, 0x010f, "Camera maker");
      add(main, 0x0110, "Camera model");
      add(main, 0x0131, "Software");
      add(main, 0x013b, "Author");
      add(main, 0x8298, "Copyright");
      add(main, 0x0132, "Date");
      add(sub, 0x9003, "Date taken");
      add(sub, 0xa431, "Camera serial number");
      if (main.has(0x8825)) {
        const gps = entries(u32(main.get(0x8825) + 8));
        const degrees = (value, ref) => {
          const at = u32(gps.get(value) + 8);
          const part = (i) => u32(at + i * 8) / u32(at + i * 8 + 4);
          const d = part(0) + part(1) / 60 + part(2) / 3600;
          return (/[SW]/.test(ascii(gps.get(ref))) ? -d : d).toFixed(5);
        };
        let value = "present";
        if ([1, 2, 3, 4].every((k) => gps.has(k))) value = `${degrees(2, 1)}, ${degrees(4, 3)}`;
        if (gps.size) found.push({ label: "Location", value, risk: true });
      }
    } catch (_) {
      found.push({ label: "EXIF data", value: "present, could not be read" });
    }
  }

  function inspect(b) {
    const found = [];
    const v = new DataView(b.buffer, b.byteOffset, b.length);
    const add = (label, value = "present") => found.push({ label, value });
    if (b[0] === 0xff && b[1] === 0xd8) {
      for (let i = 2; i + 4 <= b.length && b[i] === 0xff && b[i + 1] !== 0xda && b[i + 1] !== 0xd9;) {
        const m = b[i + 1], end = i + 2 + v.getUint16(i + 2);
        if (m === 0xe1 && text(b, i + 4, i + 8) === "Exif") exif(b.subarray(i + 10, end), found);
        else if (m === 0xe1) add("XMP data");
        else if (m === 0xeb) add("Content Credentials (C2PA)");
        else if (m === 0xed) add("IPTC data (captions, author)");
        else if (m === 0xfe) add("Comment", clip(text(b, i + 4, end)));
        i = end;
      }
    } else if (b[0] === 0x89 && text(b, 1, 4) === "PNG") {
      for (let i = 8; i + 12 <= b.length; i += 12 + v.getUint32(i)) {
        const type = text(b, i + 4, i + 8), end = i + 8 + v.getUint32(i);
        if (type === "eXIf") exif(b.subarray(i + 8, end), found);
        if (["tEXt", "zTXt", "iTXt"].includes(type)) {
          const [key, ...rest] = text(b, i + 8, end).split("\0");
          add(`Text: ${clip(key)}`, type === "tEXt" ? clip(rest.join(" ")) : "present");
        }
        if (type === "tIME") add("Date modified");
        if (type === "caBX") add("Content Credentials (C2PA)");
      }
    } else if (text(b, 0, 4) === "RIFF") {
      for (let i = 12; i + 8 <= b.length;) {
        const type = text(b, i, i + 4), size = v.getUint32(i + 4, true);
        if (type === "EXIF") {
          const skip = text(b, i + 8, i + 12) === "Exif" ? 6 : 0;
          exif(b.subarray(i + 8 + skip, i + 8 + size), found);
        }
        if (type === "XMP ") add("XMP data");
        if (type === "C2PA") add("Content Credentials (C2PA)");
        i += 8 + size + (size & 1);
      }
    } else {
      const walk = (start, stop) => {
        for (let i = start; i + 8 <= stop;) {
          let size = v.getUint32(i), head = 8;
          if (size === 1) { size = Number(v.getBigUint64(i + 8)); head = 16; }
          else if (size === 0) size = stop - i;
          if (size < head || i + size > stop) return;
          const type = text(b, i + 4, i + 8), body = i + head, end = i + size;
          if (["moov", "trak", "mdia", "moof", "traf"].includes(type)) walk(body, end);
          if (["udta", "meta", "uuid"].includes(type)) {
            const s = text(b, body, end);
            const place = s.match(/[+-]\d{1,2}\.\d+[+-]\d{1,3}\.\d+/);
            if (place || s.includes("loci")) found.push({ label: "Location", value: place ? place[0] : "present", risk: true });
            add("Video tags (title, device, software)");
          }
          if (type === "mvhd" && b.subarray(body + 4, body + (b[body] === 1 ? 20 : 12)).some(Boolean)) add("Recording date");
          i = end;
        }
      };
      walk(0, b.length);
    }
    // The same item can be stored in several places.
    return [...new Map(found.map((f) => [f.label + f.value, f])).values()];
  }

  if (typeof module !== "undefined") module.exports = inspect; else root.inspect = inspect;
})(this);
