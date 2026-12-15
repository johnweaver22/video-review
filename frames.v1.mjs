const MAX_TIMING_BYTES = 48 * 1024 * 1024;
const MAX_FRAMES = 2_000_000;

function typeAt(view, offset) {
  return String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + offset, 4));
}

function integer64(view, offset, signed = false) {
  const number = Number(signed ? view.getBigInt64(offset) : view.getBigUint64(offset));
  if (!Number.isSafeInteger(number)) throw new Error('Unsupported movie size');
  return number;
}

function boxes(view, start, end) {
  const result = [];
  let offset = start;
  while (offset + 8 <= end) {
    let size = view.getUint32(offset);
    const type = typeAt(view, offset + 4);
    let header = 8;
    if (size === 1) {
      if (offset + 16 > end) throw new Error('Incomplete movie box');
      size = integer64(view, offset + 8);
      header = 16;
    }
    if (size === 0) size = end - offset;
    if (size < header || offset + size > end) throw new Error('Incomplete movie box');
    result.push({ type, body: offset + header, end: offset + size });
    offset += size;
  }
  return result;
}

function child(view, parent, type) {
  return boxes(view, parent.body, parent.end).find(box => box.type === type);
}

function timescale(view, box) {
  if (!box) throw new Error('Missing movie clock');
  return view.getUint32(box.body + (view.getUint8(box.body) === 1 ? 20 : 12));
}

function runs(view, box, signed = false) {
  if (!box) return [];
  const count = view.getUint32(box.body + 4);
  if (count > MAX_FRAMES || box.body + 8 + count * 8 > box.end) throw new Error('Invalid timing table');
  const result = [];
  for (let i = 0; i < count; i++) {
    const start = box.body + 8 + i * 8;
    result.push([view.getUint32(start), signed ? view.getInt32(start + 4) : view.getUint32(start + 4)]);
  }
  return result;
}

function edits(view, trak, movieScale, trackScale) {
  const edit = child(view, trak, 'edts');
  const list = edit && child(view, edit, 'elst');
  if (!list) return [];
  const long = view.getUint8(list.body) === 1;
  const stride = long ? 20 : 12;
  const count = view.getUint32(list.body + 4);
  if (count > 10000 || list.body + 8 + count * stride > list.end) throw new Error('Invalid movie edits');
  const result = [];
  for (let i = 0; i < count; i++) {
    const start = list.body + 8 + i * stride;
    const duration = long ? integer64(view, start) : view.getUint32(start);
    const media = long ? integer64(view, start + 8, true) : view.getInt32(start + 4);
    const rateOffset = start + (long ? 16 : 8);
    const rate = view.getInt16(rateOffset) + view.getUint16(rateOffset + 2) / 65536;
    if (rate <= 0 && media !== -1) throw new Error('Unsupported movie edit speed');
    result.push({ duration: duration / movieScale, media: media === -1 ? null : media / trackScale, rate });
  }
  return result;
}

export async function readMovieFrames(file) {
  let offset = 0;
  let movie;
  while (offset + 8 <= file.size) {
    const header = new DataView(await file.slice(offset, Math.min(file.size, offset + 16)).arrayBuffer());
    let size = header.getUint32(0);
    const type = typeAt(header, 4);
    if (size === 1) size = integer64(header, 8);
    if (size === 0) size = file.size - offset;
    if (size < 8 || offset + size > file.size) throw new Error('Invalid movie container');
    if (type === 'moov') {
      if (size > MAX_TIMING_BYTES) throw new Error('Movie timing table too large');
      movie = await file.slice(offset, offset + size).arrayBuffer();
      break;
    }
    offset += size;
  }
  if (!movie) throw new Error('Frame timing unavailable for this format');

  const view = new DataView(movie);
  const root = boxes(view, 0, view.byteLength)[0];
  const movieScale = timescale(view, child(view, root, 'mvhd'));
  let videoTrack;
  for (const trak of boxes(view, root.body, root.end).filter(box => box.type === 'trak')) {
    const media = child(view, trak, 'mdia');
    const handler = media && child(view, media, 'hdlr');
    if (handler && typeAt(view, handler.body + 8) === 'vide') {
      videoTrack = { trak, media };
      break;
    }
  }
  if (!videoTrack) throw new Error('Missing video track');

  const { trak, media } = videoTrack;
  const trackScale = timescale(view, child(view, media, 'mdhd'));
  if (!movieScale || !trackScale) throw new Error('Invalid movie clock');
  const info = child(view, media, 'minf');
  const sampleTable = info && child(view, info, 'stbl');
  if (!sampleTable) throw new Error('Missing sample table');
  const decode = runs(view, child(view, sampleTable, 'stts'));
  const composition = child(view, sampleTable, 'ctts');
  const offsets = runs(view, composition, composition && view.getUint8(composition.body) === 1);
  const sampleCount = decode.reduce((sum, run) => sum + run[0], 0);
  if (!sampleCount || sampleCount > MAX_FRAMES) throw new Error('Unsupported frame table');
  if (offsets.length && offsets.reduce((sum, run) => sum + run[0], 0) !== sampleCount) {
    throw new Error('Invalid composition table');
  }

  const raw = new Float64Array(sampleCount);
  let decodedTime = 0;
  let index = 0;
  let offsetIndex = 0;
  let offsetRemaining = offsets[0]?.[0] || 0;
  for (const [count, delta] of decode) {
    if (delta <= 0) throw new Error('Invalid frame interval');
    for (let sample = 0; sample < count; sample++) {
      while (offsets.length && offsetRemaining === 0) {
        offsetIndex++;
        offsetRemaining = offsets[offsetIndex]?.[0] || 0;
      }
      raw[index++] = (decodedTime + (offsets[offsetIndex]?.[1] || 0)) / trackScale;
      decodedTime += delta;
      offsetRemaining--;
    }
  }
  raw.sort();
  const editList = edits(view, trak, movieScale, trackScale);
  let times;
  if (editList.length) {
    const mapped = [];
    let cursor = 0;
    for (const edit of editList) {
      if (edit.media !== null) {
        const end = edit.media + edit.duration * edit.rate;
        let low = 0;
        let high = raw.length;
        while (low < high) {
          const middle = Math.floor((low + high) / 2);
          if (raw[middle] < edit.media - 0.000001) low = middle + 1;
          else high = middle;
        }
        for (let index = low; index < raw.length && raw[index] < end - 0.000001; index++) {
          if (mapped.length >= MAX_FRAMES) throw new Error('Movie timing table too large');
          mapped.push(Math.max(0, cursor + (raw[index] - edit.media) / edit.rate));
        }
      }
      cursor += edit.duration;
    }
    if (mapped.length > MAX_FRAMES) throw new Error('Movie timing table too large');
    times = Float64Array.from(mapped).sort();
  } else {
    times = raw.filter(time => time >= 0);
  }
  if (!times.length) throw new Error('Missing presentation frames');
  const fps = sampleCount * trackScale / decodedTime;
  const variable = new Set(decode.map(run => run[1])).size > 1 ||
    editList.some(edit => edit.rate !== 1 && edit.media !== null);
  return { times, fps, variable };
}
