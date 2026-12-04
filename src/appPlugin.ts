import {
  workspace,
  bitable,
  dashboard,
  DashboardState,
  FieldType,
  type IBaseInfo,
  type IFieldMeta,
  type ITableMeta,
  type ITable,
  type IOpenAttachment,
  type IOpenCellValue,
} from '@lark-base-open/js-sdk'

export type SaveConfigOptions = {
  baseToken: string
  tableId: string
  tableName?: string
}

/** 单条记录的附件信息（nil 化，便于界面预览与改名计算） */
export type AttachmentItem = {
  token: string
  name: string
  size: number
  type: string
  timeStamp: number
  permission?: {
    tableId: string
    recordId: string
    fieldId: string
  }
}

export type RecordItem = {
  recordId: string
  fields: Record<string, IOpenCellValue>
}

export type BitableContext = {
  baseToken: string
  tableId: string
  tableName: string
  tables: ITableMeta[]
  fields: IFieldMeta[]
  getRecords: () => Promise<RecordItem[]>
  /** 读取某单元格的附件数组 */
  getAttachments: (fieldId: string, recordId: string) => Promise<AttachmentItem[]>
  /** 直接写回附件单元格（保留 token，仅尝试改 name） */
  setAttachments: (fieldId: string, recordId: string, items: AttachmentItem[]) => Promise<boolean>
  /** 取附件下载链接 */
  getAttachmentUrls: (tokens: string[], fieldId: string, recordId: string) => Promise<string[]>
  /** 用指定文件名上传文件，返回新 token 列表 */
  uploadFiles: (files: File[]) => Promise<string[]>
}

const PREVIEW_TABLES: ITableMeta[] = [
  { id: 'demo', name: '演示数据表（本地预览）', isSync: false },
]

export const PREVIEW_FIELDS = [
  { id: 'fld_name', name: '项目名称', type: FieldType.Text, isPrimary: true, property: {} },
  { id: 'fld_customer', name: '客户', type: FieldType.Text, isPrimary: false, property: {} },
  { id: 'fld_sku', name: 'SKU', type: FieldType.Text, isPrimary: false, property: {} },
  { id: 'fld_files', name: '附件', type: FieldType.Attachment, isPrimary: false, property: {} },
] as unknown as IFieldMeta[]

export const PREVIEW_ATTACHMENTS: AttachmentItem[] = [
  { token: 'demo-token-1', name: 'IMG_20240101_001.jpg', size: 524288, type: 'image/jpeg', timeStamp: 1704067200000 },
  { token: 'demo-token-2', name: '合同扫描件.pdf', size: 1048576, type: 'application/pdf', timeStamp: 1704153600000 },
  { token: 'demo-token-3', name: '交付清单_v2.xlsx', size: 262144, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', timeStamp: 1704240000000 },
]

/** 只有本机开发服务器才算本地预览；飞书部署域名是线上环境。 */
export function isPreview() {
  if (typeof window === 'undefined') return false
  const host = window.location.hostname.toLowerCase()
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.app.workbuddy.host')
}

/** 配置态 = 添加/编辑组件时的 iframe；读不到状态按运行态处理。 */
export function isConfiguring(): boolean {
  try {
    const state = dashboard.state
    return state === DashboardState.Create || state === DashboardState.Config
  } catch {
    return false
  }
}

/* -------------------- 仅配置态可调用（workspace.* 是 config-only API） -------------------- */

export async function listBases(): Promise<IBaseInfo[]> {
  const result = await workspace.getBaseList({})
  return result.base_list
}

export async function listTablesInBase(baseToken: string): Promise<ITableMeta[]> {
  const app = await workspace.getBitable(baseToken)
  if (!app) throw new Error('无法访问该多维表格，请确认已授权给当前应用')
  return (await app.base.getTableMetaList()) as ITableMeta[]
}

export async function listFieldsInBase(baseToken: string, tableId: string): Promise<IFieldMeta[]> {
  const app = await workspace.getBitable(baseToken)
  if (!app) throw new Error('无法访问该多维表格，请确认已授权给当前应用')
  const table = await app.base.getTable(tableId)
  return (await table.getFieldMetaList()) as IFieldMeta[]
}

/* -------------------- 配置读写 -------------------- */

export async function readConfig(): Promise<SaveConfigOptions | null> {
  try {
    const config = await dashboard.getConfig()
    const condition = Array.isArray(config.dataConditions) ? config.dataConditions[0] : config.dataConditions
    if (condition?.tableId) {
      const tableName = typeof config.customConfig?.tableName === 'string' ? config.customConfig.tableName : ''
      return { baseToken: condition.baseToken ?? '', tableId: condition.tableId, tableName }
    }
  } catch {
    // 未配置或运行环境不支持时返回 null
  }
  return null
}

/**
 * customConfig 只放极轻量数据。历史上把整表字段写进去会导致「添加图表失败」。
 */
export async function saveConfig(options: SaveConfigOptions): Promise<boolean> {
  return dashboard.saveConfig({
    dataConditions: [{ baseToken: options.baseToken, tableId: options.tableId }],
    customConfig: { renamerVersion: 1, tableName: options.tableName ?? '' },
  })
}

/* -------------------- 仅运行态可调用（全局 bitable 已绑定目标表格） -------------------- */

function toAttachment(item: IOpenAttachment): AttachmentItem {
  return {
    token: item.token,
    name: item.name,
    size: item.size,
    type: item.type,
    timeStamp: item.timeStamp,
    permission: item.permission
      ? {
          tableId: item.permission.tableId,
          recordId: item.permission.recordId,
          fieldId: item.permission.fieldId,
        }
      : undefined,
  }
}

/**
 * 运行态：全局 bitable 已绑定到配置时选中的表，tableId 随配置保存。
 * 关键：不能在 View 态调用 base.getTableMetaList()（config-only）；
 * 直接用 tableId 打开表、读字段、读写单元格即可。
 */
export async function loadBoundBitable(tableId?: string, tableName?: string): Promise<BitableContext> {
  const base = bitable?.base
  if (!base) throw new Error('飞书尚未把数据表绑定到当前组件，请删除组件后重新添加并在添加时选择数据表')
  if (!tableId) throw new Error('未找到已绑定的数据表，请删除组件后重新添加，并在添加时选择数据表')

  let table: ITable
  try {
    table = await base.getTable(tableId)
  } catch (caught) {
    throw new Error(`打开数据表失败：${caught instanceof Error ? caught.message : String(caught)}`)
  }

  let fields: IFieldMeta[]
  try {
    fields = (await table.getFieldMetaList()) as IFieldMeta[]
  } catch (caught) {
    throw new Error(`读取数据表字段失败：${caught instanceof Error ? caught.message : String(caught)}`)
  }
  if (fields.length === 0) throw new Error('所选数据表没有字段，请先在多维表格中创建字段')

  const name = tableName || '已绑定的数据表'
  const tables: ITableMeta[] = [{ id: tableId, name, isSync: false }]

  /** 分页读取全部记录 */
  async function getRecords(): Promise<RecordItem[]> {
    const all: RecordItem[] = []
    let pageToken: number | undefined
    // getRecordsByPage 的 pageToken 是数字页码；最多读 500 页兜底防止异常死循环
    for (let page = 0; page < 500; page += 1) {
      const response = await table.getRecordsByPage({
        pageSize: 200,
        ...(pageToken !== undefined ? { pageToken } : {}),
      })
      for (const record of response.records) {
        all.push({
          recordId: record.recordId,
          fields: record.fields as Record<string, IOpenCellValue>,
        })
      }
      if (!response.hasMore) break
      const next = response.pageToken
      if (next == null || next === pageToken) break
      pageToken = next
    }
    return all
  }

  async function getAttachments(fieldId: string, recordId: string): Promise<AttachmentItem[]> {
    const value = await table.getCellValue(fieldId, recordId)
    if (!Array.isArray(value)) return []
    const items = value.filter((item: unknown) => {
      return Boolean(item) && typeof item === 'object' && 'token' in (item as object)
    }) as IOpenAttachment[]
    return items.map(toAttachment)
  }

  async function setAttachments(fieldId: string, recordId: string, items: AttachmentItem[]): Promise<boolean> {
    const value = items.map((item) => ({
      token: item.token,
      name: item.name,
      size: item.size,
      type: item.type,
      timeStamp: item.timeStamp,
      ...(item.permission ? { permission: item.permission } : {}),
    })) as unknown as IOpenCellValue
    return table.setCellValue(fieldId, recordId, value)
  }

  async function getAttachmentUrls(tokens: string[], fieldId: string, recordId: string): Promise<string[]> {
    return table.getCellAttachmentUrls(tokens, fieldId, recordId)
  }

  async function uploadFiles(files: File[]): Promise<string[]> {
    return base.batchUploadFile(files)
  }

  return {
    baseToken: '',
    tableId,
    tableName: name,
    tables,
    fields,
    getRecords,
    getAttachments,
    setAttachments,
    getAttachmentUrls,
    uploadFiles,
  }
}

export { PREVIEW_TABLES }
