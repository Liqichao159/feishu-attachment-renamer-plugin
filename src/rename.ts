/** 命名规则配置：对齐 Firefly「附件批量重命名」的核心逻辑 */
export type ReplaceRule = { from: string; to: string }

export type RenameRules = {
  /** 查找替换，按顺序执行 */
  replacements: ReplaceRule[]
  /** 前缀 */
  prefix: string
  /** 后缀（加在扩展名之前） */
  suffix: string
  /** 自动序号 */
  number: {
    enabled: boolean
    start: number
    digits: number
    separator: string
    /** 序号放在文件名前还是后（扩展名之前） */
    position: 'before' | 'after'
  }
  /** 需要写入文件名的字段值（字段 id 列表），按顺序拼接 */
  fieldIds: string[]
  /** 字段值与原名之间的分隔符 */
  fieldSeparator: string
  /** 是否保留扩展名 */
  keepExtension: boolean
}

export const DEFAULT_RULES: RenameRules = {
  replacements: [],
  prefix: '',
  suffix: '',
  number: {
    enabled: false,
    start: 1,
    digits: 3,
    separator: '_',
    position: 'before',
  },
  fieldIds: [],
  fieldSeparator: '_',
  keepExtension: true,
}

/** 拆分文件名主体与扩展名 */
export function splitExtension(name: string): { base: string; ext: string } {
  const dot = name.lastIndexOf('.')
  if (dot > 0 && dot < name.length - 1) {
    return { base: name.slice(0, dot), ext: name.slice(dot) }
  }
  return { base: name, ext: '' }
}

/** 把字段值转成可放进文件名的安全文本 */
function safeFieldValue(value: unknown): string {
  if (value == null) return ''
  if (Array.isArray(value)) {
    return value.map(safeFieldValue).filter(Boolean).join('-')
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    if ('text' in record) return String(record.text ?? '')
    if ('name' in record) return String(record.name ?? '')
    if ('value' in record) return String(record.value ?? '')
    return ''
  }
  // Windows / 飞书文件名非法字符
  return String(value).replace(/[\\/:*?"<>|\r\n\t]/g, '').trim()
}

/**
 * 计算新文件名。
 * @param original 原文件名
 * @param rules 命名规则
 * @param fieldValues 当前记录中字段 id -> 值
 * @param sequence 自动序号（全局递增，从 start 开始）
 */
export function computeNewName(
  original: string,
  rules: RenameRules,
  fieldValues: Record<string, unknown>,
  sequence: number,
): string {
  const { base, ext } = splitExtension(original)
  let working = rules.keepExtension ? base : original

  // 1) 查找替换
  for (const rule of rules.replacements) {
    if (!rule.from) continue
    working = working.split(rule.from).join(rule.to)
  }

  // 2) 字段信息入名（放在最前）
  const fieldParts = rules.fieldIds
    .map((id) => safeFieldValue(fieldValues[id]))
    .filter(Boolean)
  if (fieldParts.length > 0) {
    working = `${fieldParts.join(rules.fieldSeparator)}${rules.fieldSeparator}${working}`
  }

  // 3) 自动序号
  if (rules.number.enabled) {
    const text = String(sequence).padStart(Math.max(1, rules.number.digits), '0')
    const sep = rules.number.separator
    working = rules.number.position === 'before' ? `${text}${sep}${working}` : `${working}${sep}${text}`
  }

  // 4) 前后缀
  if (rules.prefix) working = `${rules.prefix}${working}`
  if (rules.suffix) working = `${working}${rules.suffix}`

  // 5) 扩展名
  const finalExt = rules.keepExtension ? ext : ''
  return `${working}${finalExt}`
}

/** 规则是否会产生任何变化（用于禁用“应用”按钮） */
export function rulesHaveEffect(rules: RenameRules): boolean {
  return (
    rules.replacements.some((rule) => rule.from !== '') ||
    rules.prefix !== '' ||
    rules.suffix !== '' ||
    rules.number.enabled ||
    rules.fieldIds.length > 0 ||
    !rules.keepExtension
  )
}
