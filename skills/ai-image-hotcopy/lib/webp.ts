/**
 * WebP → PNG 转码（纯 WASM，无原生依赖，跟着包走）。
 *
 * 【2026-11-18 主人要求转码】上游有时返回 **WebP**（字节头 `RIFF....WEBP`）却在地址里写 ".png" ——
 * 上架平台（OZON 等）不认 WebP，所以**落盘前统一转成 PNG**。
 *
 * 用 `webp-wasm`（libwebp 编译成 wasm，约 525KB，纯 JS+wasm，Windows/Mac/Linux 通用）
 * 解码成 RGBA，再用**本包自己的** PNG 编码器（lib/imageCompress.ts）写出来 —— 不引入任何原生依赖。
 *
 * 转码失败不抛错：调用方会把 WebP **按真实扩展名 .webp** 存下来 + 在报告里能看到（宁可留着也别丢图）。
 */

/** 按字节头判断格式（不看文件名 —— 文件名经常撒谎）。 */
export function sniffImageFormat(bytes: Uint8Array): 'png' | 'jpeg' | 'webp' | 'gif' | 'bmp' | 'unknown' {
  const b = bytes
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp'
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png'
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) return 'jpeg'
  if (b.length > 3 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'gif'
  if (b.length > 2 && b[0] === 0x42 && b[1] === 0x4d) return 'bmp'
  return 'unknown'
}

/**
 * WebP → PNG。成功返回 PNG 字节；解不开返回 null（调用方自行决定怎么存）。
 */
export async function webpToPng(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const mod: any = await import('webp-wasm')
    const api = mod?.default ?? mod
    if (typeof api?.load === 'function') await api.load()
    const image = await api.decode(bytes)
    if (!image?.width || !image?.height || !image?.data) return null
    const { encodePng } = await import('./imageCompress.ts')
    const rgba = new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength)
    return encodePng({ width: image.width, height: image.height, rgba })
  } catch {
    return null
  }
}

/**
 * 落盘前统一处理：**WebP 自动转 PNG**，别的格式原样返回。
 *
 * 返回 `{ bytes, ext, note }`：note 非空时说明发生了什么（给报告用）。
 */
export async function normalizeForSave(bytes: Uint8Array): Promise<{ bytes: Uint8Array; ext: string; note: string }> {
  const kind = sniffImageFormat(bytes)
  if (kind === 'webp') {
    const png = await webpToPng(bytes)
    if (png) return { bytes: png, ext: '.png', note: '（上游给的是 WebP，已转成 PNG）' }
    return { bytes, ext: '.webp', note: '（上游给的是 WebP，转码失败，已按 .webp 存）' }
  }
  const ext = kind === 'png' ? '.png' : kind === 'jpeg' ? '.jpg' : kind === 'gif' ? '.gif' : kind === 'bmp' ? '.bmp' : '.png'
  return { bytes, ext, note: '' }
}
