/**
 * 发去识别之前，先把参考图压小。**零依赖**：只用 Node 自带的 zlib。
 *
 * 【为什么要它】本地图是转成 base64 塞进请求体的，base64 之后体积还要再涨约 1/3。
 * 本站网关对超过约 0.9MB 的请求体会直接掐断（见 lessons.ts 的 LARGE_PAYLOAD_BYTES）。
 * 一张 1086×1448 的截图原样发过去就已经贴着这条线了 —— 表现出来就是"识别很慢、有时直接失败"。
 *
 * 【为什么不装 sharp】这个技能包的 package.json 刻意保持零依赖（只有 MCP SDK），
 * 目的是"拷到任何一台装了 Node 的机器上就能跑"。装了 sharp 就变成还要 npm install + 原生二进制。
 * 所以这里用 zlib 手写 PNG 的解码 / 等比缩小 / 重编码。
 *
 * 【能压什么、不能压什么】
 *   · 能压：8 位、非隔行的 PNG（灰度 / RGB / 调色板 / 带 alpha 都支持）。
 *   · 不能压：JPEG / WebP / 16 位 / 隔行 PNG —— 解不开就原样返回，并给一句提示，
 *     那种图请改走"直链"（网关自己去下载，不吃请求体）。
 */

import { deflateSync, inflateSync } from 'node:zlib'

export interface RawImage {
  width: number
  height: number
  /** RGBA，每像素 4 字节 */
  rgba: Uint8Array
}

export interface ShrinkOptions {
  /** 最长边上限（像素），默认 1024 */
  maxSide?: number
  /** 编码后字节上限，默认 600KB（base64 后约 800KB，留出安全余量） */
  maxBytes?: number
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/* ------------------------------------------------------------------ *
 * PNG 解码
 * ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** 是 PNG 吗（只看魔数，够用了）。 */
export function isPng(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false
  return PNG_SIGNATURE.every((value, index) => bytes[index] === value)
}

/**
 * 解 8 位、非隔行的 PNG。解不开返回 null（调用方原样发，不要因为它崩掉）。
 *
 * 解 PNG 分三步：① 把 IDAT 拼起来 inflate；② 按每行的 filter 类型还原原始像素
 * （PNG 每行开头有一个字节说明这行用了哪种预测，1~4 都要从前一个字节/上一行推回来）；
 * ③ 按颜色类型摊成 RGBA，后面统一按 RGBA 处理。
 */
export function decodePng(bytes: Uint8Array): RawImage | null {
  if (!isPng(bytes)) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = -1
  let interlace = 0
  let palette: Uint8Array | null = null
  let paletteAlpha: Uint8Array | null = null
  const idat: Buffer[] = []

  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset)
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7])
    const dataStart = offset + 8
    if (dataStart + length + 4 > bytes.length) break
    const data = bytes.subarray(dataStart, dataStart + length)
    if (type === 'IHDR') {
      width = view.getUint32(dataStart)
      height = view.getUint32(dataStart + 4)
      bitDepth = data[8]
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'PLTE') {
      palette = data
    } else if (type === 'tRNS') {
      paletteAlpha = data
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data))
    } else if (type === 'IEND') {
      break
    }
    offset = dataStart + length + 4
  }

  if (!width || !height || bitDepth !== 8 || interlace !== 0 || !idat.length) return null
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0
  if (!channels) return null
  if (colorType === 3 && !palette) return null

  let raw: Buffer
  try {
    raw = inflateSync(Buffer.concat(idat))
  } catch {
    return null
  }

  const stride = width * channels
  if (raw.length < (stride + 1) * height) return null
  const pixels = new Uint8Array(stride * height)
  let cursor = 0
  for (let y = 0; y < height; y += 1) {
    const filter = raw[cursor]
    cursor += 1
    const line = raw.subarray(cursor, cursor + stride)
    cursor += stride
    const rowStart = y * stride
    for (let i = 0; i < stride; i += 1) {
      const left = i >= channels ? pixels[rowStart + i - channels] : 0
      const up = y > 0 ? pixels[rowStart - stride + i] : 0
      const upLeft = y > 0 && i >= channels ? pixels[rowStart - stride + i - channels] : 0
      let value = line[i]
      if (filter === 1) value += left
      else if (filter === 2) value += up
      else if (filter === 3) value += (left + up) >> 1
      else if (filter === 4) {
        const p = left + up - upLeft
        const pa = Math.abs(p - left)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - upLeft)
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft
      }
      pixels[rowStart + i] = value & 0xff
    }
  }

  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0, src = 0, dst = 0; i < width * height; i += 1, src += channels, dst += 4) {
    if (colorType === 0) {
      const gray = pixels[src]
      rgba[dst] = gray
      rgba[dst + 1] = gray
      rgba[dst + 2] = gray
      rgba[dst + 3] = 255
    } else if (colorType === 2) {
      rgba[dst] = pixels[src]
      rgba[dst + 1] = pixels[src + 1]
      rgba[dst + 2] = pixels[src + 2]
      rgba[dst + 3] = 255
    } else if (colorType === 3) {
      const index = pixels[src]
      rgba[dst] = palette![index * 3] ?? 0
      rgba[dst + 1] = palette![index * 3 + 1] ?? 0
      rgba[dst + 2] = palette![index * 3 + 2] ?? 0
      rgba[dst + 3] = paletteAlpha && index < paletteAlpha.length ? paletteAlpha[index] : 255
    } else if (colorType === 4) {
      const gray = pixels[src]
      rgba[dst] = gray
      rgba[dst + 1] = gray
      rgba[dst + 2] = gray
      rgba[dst + 3] = pixels[src + 1]
    } else {
      rgba[dst] = pixels[src]
      rgba[dst + 1] = pixels[src + 1]
      rgba[dst + 2] = pixels[src + 2]
      rgba[dst + 3] = pixels[src + 3]
    }
  }
  return { width, height, rgba }
}

/* ------------------------------------------------------------------ *
 * PNG 编码
 * ------------------------------------------------------------------ */

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([length, body, crc])
}

/** 把 RGBA 编成 PNG（8 位、真彩+alpha、逐行 filter=0，压不压得动交给 deflate）。 */
export function encodePng(image: RawImage): Uint8Array {
  const { width, height, rgba } = image
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const idat = deflateSync(raw, { level: 9 })
  return new Uint8Array(
    Buffer.concat([
      Buffer.from(PNG_SIGNATURE),
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', idat),
      pngChunk('IEND', Buffer.alloc(0)),
    ]),
  )
}

/* ------------------------------------------------------------------ *
 * 等比缩小 + 整体流程
 * ------------------------------------------------------------------ */

/**
 * 均匀降色深：每通道只留 `bits` 位（带四舍五入，避免整体变暗）。
 *
 * 【为什么必须做这一步】PNG 存照片本来就低效：照片里有大量渐变噪声，deflate 压不动，
 * 一张 1024×1365 的照片 PNG 能到 1.5MB 以上。只靠缩尺寸的话，要么超线、要么缩到三四百像素（识别就瞎了）。
 * 把每通道从 8 位降到 5 位（32 级），平滑区域直接变成同一块同色，deflate 立刻能压；
 * 而分辨率保住，模型照样能看清商品的形状、文字和版式。
 */
export function quantizeBits(image: RawImage, bits: number): RawImage {
  const levels = (1 << bits) - 1
  const out = new Uint8Array(image.rgba.length)
  for (let i = 0; i < image.rgba.length; i += 1) {
    const value = image.rgba[i]
    // alpha 不动（不然透明区会变脏）；RGB 四舍五入到最近的档位
    out[i] = i % 4 === 3 ? value : Math.round((Math.round((value / 255) * levels) / levels) * 255)
  }
  return { width: image.width, height: image.height, rgba: out }
}

/** 面积平均缩小。比"隔点抽样"慢一点，但缩完不发毛，识别看得更准。 */
export function resizeBox(image: RawImage, targetWidth: number, targetHeight: number): RawImage {
  const width = Math.max(1, Math.round(targetWidth))
  const height = Math.max(1, Math.round(targetHeight))
  const out = new Uint8Array(width * height * 4)
  const stepX = image.width / width
  const stepY = image.height / height
  for (let y = 0; y < height; y += 1) {
    const fromY = Math.floor(y * stepY)
    const toY = Math.max(fromY + 1, Math.min(image.height, Math.ceil((y + 1) * stepY)))
    for (let x = 0; x < width; x += 1) {
      const fromX = Math.floor(x * stepX)
      const toX = Math.max(fromX + 1, Math.min(image.width, Math.ceil((x + 1) * stepX)))
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let count = 0
      for (let sy = fromY; sy < toY; sy += 1) {
        for (let sx = fromX; sx < toX; sx += 1) {
          const p = (sy * image.width + sx) * 4
          r += image.rgba[p]
          g += image.rgba[p + 1]
          b += image.rgba[p + 2]
          a += image.rgba[p + 3]
          count += 1
        }
      }
      const q = (y * width + x) * 4
      out[q] = Math.round(r / count)
      out[q + 1] = Math.round(g / count)
      out[q + 2] = Math.round(b / count)
      out[q + 3] = Math.round(a / count)
    }
  }
  return { width, height, rgba: out }
}

export interface ShrinkResult {
  bytes: Uint8Array
  changed: boolean
  /** 给人看的一句话（没压就说为什么没压） */
  note: string
}

const formatBytes = (value: number): string => (value >= 1048576 ? `${(value / 1048576).toFixed(2)}MB` : `${Math.round(value / 1024)}KB`)

/**
 * 需要就压：先按最长边限制尺寸，编完还超字节上限就再缩 20%，最多试几轮。
 *
 * 为什么要"编完再看体积"：PNG 是压缩格式，照片类图压完能有多大，事先算不准 ——
 * 只能编一次量一次，超了就再缩一点。
 */
export function shrinkImage(bytes: Uint8Array, options: ShrinkOptions = {}): ShrinkResult {
  const maxSide = options.maxSide ?? 1024
  const maxBytes = options.maxBytes ?? 600 * 1024
  const original = formatBytes(bytes.length)
  if (!isPng(bytes)) {
    return { bytes, changed: false, note: `参考图不是 PNG（多半是 JPEG/WebP），没动它（${original}）；要压小请改走直链` }
  }
  const decoded = decodePng(bytes)
  if (!decoded) {
    return { bytes, changed: false, note: `这张 PNG 解不开（可能是 16 位或隔行），没动它（${original}）` }
  }
  if (bytes.length <= maxBytes && Math.max(decoded.width, decoded.height) <= maxSide) {
    return { bytes, changed: false, note: '' }
  }

  let base = decoded
  const limit = maxSide / Math.max(base.width, base.height)
  if (limit < 1) base = resizeBox(base, base.width * limit, base.height * limit)

  /*
   * 候选顺序 = 「先保分辨率、只降色深，实在还超再缩尺寸」。
   *
   * 实测（1086×1448 的照片，编成 PNG）：
   *   1024px 原色 1628KB → 6 位 730KB → 5 位 460KB → 4 位 277KB
   * 也就是「降到 5 位」就能在满分辨率下过线；而一味缩尺寸要缩到 40% 才够。
   * 对识别来说，分辨率比色彩精度重要得多 —— 所以顺序不能反过来。
   */
  const candidates: Array<{ image: RawImage; how: string }> = [{ image: base, how: '原色' }]
  for (const bits of [6, 5, 4]) candidates.push({ image: quantizeBits(base, bits), how: `每通道 ${bits} 位` })
  for (let extra = 1; extra <= 4; extra += 1) {
    const factor = 0.85 ** extra
    const scaled = resizeBox(base, base.width * factor, base.height * factor)
    candidates.push({ image: quantizeBits(scaled, 5), how: `缩到 ${Math.round(factor * 100)}% + 每通道 5 位` })
  }

  let picked = candidates[0]
  let encoded = encodePng(picked.image)
  for (const candidate of candidates) {
    const out = encodePng(candidate.image)
    if (out.length <= maxBytes || out.length < encoded.length) {
      picked = candidate
      encoded = out
    }
    if (out.length <= maxBytes) break
  }

  const scale = Math.round((picked.image.width / decoded.width) * 100)
  const how = scale < 100 ? `${picked.how}、缩到 ${scale}%` : picked.how
  return {
    bytes: encoded,
    changed: true,
    note:
      `参考图 ${decoded.width}×${decoded.height}/${original} → ${picked.image.width}×${picked.image.height}/${formatBytes(encoded.length)}` +
      `（${how}，发识别前自动压的）`,
  }
}
