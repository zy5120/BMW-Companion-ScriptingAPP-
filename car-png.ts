// 仅在 App 处理刚缩小并重新编码的车图。组件始终只读普通 PNG。
// PNG 的 IDAT 使用 zlib 封装，部分系统的 Compression.zlib 只处理裸 DEFLATE。
function view(bytes: Uint8Array) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
}

function adler32(bytes: Uint8Array) {
  let a = 1, b = 0
  for (const n of bytes) {
    a = (a + n) % 65521
    b = (b + a) % 65521
  }
  return ((b << 16) | a) >>> 0
}

function inflate(stream: Uint8Array, size: number) {
  const checksum = view(stream).getUint32(stream.length - 4)
  for (const data of [stream.slice(2, -4), stream]) {
    try {
      const raw = Data.fromUint8Array(data)?.decompressed(CompressionAlgorithm.zlib)
      const bytes = raw?.size === size ? raw.toUint8Array() : null
      if (bytes && adler32(bytes) === checksum) return bytes
    } catch {}
  }
  return null
}

function deflate(raw: Uint8Array) {
  const bytes = Data.fromUint8Array(raw)?.compressed(CompressionAlgorithm.zlib).toUint8Array()
  if (!bytes?.length) return null
  const sum = adler32(raw)
  if (bytes.length >= 6 && (bytes[0] & 15) === 8 && (bytes[0] * 256 + bytes[1]) % 31 === 0 &&
      view(bytes).getUint32(bytes.length - 4) === sum) return bytes
  const stream = new Uint8Array(bytes.length + 6)
  stream.set([0x78, 0x9c])
  stream.set(bytes, 2)
  view(stream).setUint32(stream.length - 4, sum)
  return stream
}

function paeth(left: number, up: number, corner: number) {
  const a = Math.abs(up - corner), b = Math.abs(left - corner)
  const c = Math.abs(left + up - 2 * corner)
  return a <= b && a <= c ? left : b <= c ? up : corner
}

// 原地还原 PNG 的五种行滤镜，保留每行首字节以免再复制一份 RGBA。
function unfilter(raw: Uint8Array, stride: number, channels: number) {
  for (let row = 0; row < raw.length; row += stride) {
    const filter = raw[row]
    if (filter > 4) return false
    if (!filter) continue
    for (let i = row + 1; i < row + stride; i++) {
      const left = i > row + channels ? raw[i - channels] : 0
      const up = row ? raw[i - stride] : 0
      const corner = row && i > row + channels ? raw[i - stride - channels] : 0
      raw[i] += filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, corner)
    }
  }
  return true
}

type Bin = { values: number[]; count: number; index: number }

// 每次选取总误差最大的颜色区间，沿方差最大的通道按加权平均值切分。
function group(bins: Bin[]) {
  const sum = [0, 0, 0, 0], squares = [0, 0, 0, 0]
  let total = 0
  for (const { values, count } of bins) {
    total += count
    for (let i = 0; i < 4; i++) {
      sum[i] += values[i] * count
      squares[i] += values[i] * values[i] * count
    }
  }
  const mean = sum.map(n => n / total)
  let axis = 0, error = 0
  for (let i = 0; i < 4; i++) {
    // 提高透明度误差的权重，保留轮廓和车轮下方的投影。
    const score = (squares[i] - sum[i] * mean[i]) * (i === 3 ? 2 : 1)
    if (score > error) { axis = i; error = score }
  }
  return { bins, mean, axis, error }
}

function palette(raw: Uint8Array, width: number, height: number, channels: number) {
  // 按预乘色聚合相邻颜色，透明背景、阴影及不透明车身分别保留。
  const bins = new Map<number, Bin>()
  const pixels: Bin[] = []
  for (let i = 0; i < raw.length;) {
    i++
    for (let x = 0; x < width; x++, i += channels) {
      const a = channels === 4 ? raw[i + 3] : 255
      const r = Math.round(raw[i] * a / 255), g = Math.round(raw[i + 1] * a / 255), b = Math.round(raw[i + 2] * a / 255)
      const alpha = a === 0 ? 0 : a === 255 ? 65 : 1 + (a >> 2)
      const key = (alpha << 18) | ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2)
      let bin = bins.get(key)
      if (!bin) {
        bin = { values: [0, 0, 0, 0], count: 0, index: 0 }
        bins.set(key, bin)
      }
      bin.count++
      bin.values[0] += r; bin.values[1] += g; bin.values[2] += b; bin.values[3] += a
      pixels.push(bin)
    }
  }
  const layers: Bin[][] = [[], [], []]
  for (const bin of bins.values()) {
    bin.values = bin.values.map(n => n / bin.count)
    const a = bin.values[3]
    layers[a === 0 ? 0 : a === 255 ? 2 : 1].push(bin)
  }
  const groups = layers.filter(layer => layer.length).map(group)
  const colors = width * height > 32000 ? 184 : 120
  while (groups.length < colors) {
    let best = 0
    for (let i = 1; i < groups.length; i++) if (groups[i].error > groups[best].error) best = i
    const { bins, mean, axis, error } = groups[best]
    if (error < 0.01) break
    const lo: Bin[] = [], hi: Bin[] = []
    for (const bin of bins) (bin.values[axis] < mean[axis] ? lo : hi).push(bin)
    if (!lo.length || !hi.length) break
    groups[best] = group(lo)
    groups.push(group(hi))
  }
  groups.sort((a, b) => a.mean[3] - b.mean[3])
  const rgb = new Uint8Array(groups.length * 3), alpha = new Uint8Array(groups.length)
  let end = 0
  groups.forEach(({ bins, mean }, index) => {
    for (const bin of bins) bin.index = index
    alpha[index] = Math.round(mean[3])
    if (alpha[index] < 255) end = index + 1
    if (alpha[index]) for (let k = 0; k < 3; k++) rgb[index * 3 + k] = Math.min(255, Math.round(255 * mean[k] / mean[3]))
  })
  const rows = new Uint8Array((width + 1) * height)
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rows[y * (width + 1) + 1 + x] = pixels[p++].index
  }
  return { rgb, alpha: alpha.subarray(0, end), rows }
}

function crc32(bytes: Uint8Array) {
  let crc = -1
  for (const n of bytes) {
    crc ^= n
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return ~crc >>> 0
}

export function indexedCarPNG(input: Data): Data | null {
  try {
    if (input.size > 512 * 1024) return null
    const src = input.toUint8Array()
    if (!src || src.length < 57) return null
    const info = view(src)
    if (info.getUint32(0) !== 0x89504e47 || info.getUint32(4) !== 0x0d0a1a0a ||
        info.getUint32(8) !== 13 || info.getUint32(12) !== 0x49484452) return null
    const w = info.getUint32(16), h = info.getUint32(20)
    if (!w || !h || w > 320 || h > 180 || src[24] !== 8 || (src[25] !== 2 && src[25] !== 6) ||
        src[26] || src[27] || src[28]) return null
    const channels = src[25] === 6 ? 4 : 3, stride = w * channels + 1
    const stream = new Uint8Array(src.length)
    let used = 0, complete = false
    for (let i = 8; i + 12 <= src.length;) {
      const size = info.getUint32(i), end = i + size + 8
      if (end + 4 > src.length || crc32(src.subarray(i + 4, end)) !== info.getUint32(end)) return null
      const tag = String.fromCharCode(...src.subarray(i + 4, i + 8))
      if (tag === "tRNS" || tag === "acTL") return null
      if (tag === "IEND") { complete = true; break }
      if (tag === "IDAT") { stream.set(src.subarray(i + 8, end), used); used += size }
      i = end + 4
    }
    if (!complete || used < 6) return null
    const raw = inflate(stream.slice(0, used), stride * h)
    if (!raw || !unfilter(raw, stride, channels)) return null
    const { rgb, alpha, rows } = palette(raw, w, h, channels)
    const body = deflate(rows)
    if (!body) return null
    const header = new Uint8Array(src.subarray(16, 29))
    header[9] = 3
    const output = new Uint8Array(8 + 4 * 12 + header.length + rgb.length + body.length + (alpha.length ? 12 + alpha.length : 0))
    output.set(src.subarray(0, 8))
    const data = view(output)
    let pos = 8
    function chunk(tag: string, bytes: Uint8Array) {
      data.setUint32(pos, bytes.length)
      for (let i = 0; i < 4; i++) output[pos + 4 + i] = tag.charCodeAt(i)
      output.set(bytes, pos + 8)
      const end = pos + 8 + bytes.length
      data.setUint32(end, crc32(output.subarray(pos + 4, end)))
      pos = end + 4
    }
    chunk("IHDR", header)
    chunk("PLTE", rgb)
    if (alpha.length) chunk("tRNS", alpha)
    chunk("IDAT", body)
    chunk("IEND", new Uint8Array())
    return Data.fromUint8Array(output)
  } catch { return null }
}
