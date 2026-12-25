/** 厂商 → 颜色。图表与图例共用同一份，避免两处色板漂移。 */
const LIGHT: Record<string, string> = {
  OpenAI: '#111827',
  Anthropic: '#c96442',
  Google: '#4285f4',
  'Z AI': '#2563eb',
  Alibaba: '#ff6a00',
  DeepSeek: '#6366f1',
  MiniMax: '#f97316',
  Kimi: '#7c3aed',
  Tencent: '#0ea5e9',
  ByteDance: '#3b82f6',
  xAI: '#374151',
  其他: '#6b7280'
}

/** 深色底上把近黑的两家提亮，否则在 #0f172a 上基本看不见。 */
const DARK_OVERRIDE: Record<string, string> = {
  OpenAI: '#e2e8f0',
  xAI: '#94a3b8',
  其他: '#94a3b8'
}

export function creatorColor(creator: string, isDark = false): string {
  if (isDark && DARK_OVERRIDE[creator]) return DARK_OVERRIDE[creator]!
  return LIGHT[creator] ?? LIGHT['其他']!
}
