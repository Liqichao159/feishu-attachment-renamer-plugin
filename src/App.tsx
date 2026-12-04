import { useCallback, useEffect, useMemo, useState } from 'react'
import { FieldType, type IBaseInfo, type IFieldMeta, type ITableMeta } from '@lark-base-open/js-sdk'
import {
  PREVIEW_ATTACHMENTS,
  PREVIEW_FIELDS,
  PREVIEW_TABLES,
  isPreview,
  listBases,
  listFieldsInBase,
  listTablesInBase,
  loadBoundBitable,
  readConfig,
  saveConfig,
  type AttachmentItem,
  type BitableContext,
} from './appPlugin'
import { computeNewName, DEFAULT_RULES, rulesHaveEffect, type RenameRules } from './rename'
import './App.css'

/** 一条改名预览：某记录的某个附件 */
type PreviewRow = {
  recordId: string
  fieldId: string
  attachment: AttachmentItem
  oldName: string
  newName: string
  changed: boolean
  /** 该记录可用于字段入名的字段值 */
  fieldValues: Record<string, unknown>
}

/** 撤销快照 */
type UndoSnapshot = {
  fieldId: string
  recordId: string
  /** 改名前该单元格的完整附件数组 */
  before: AttachmentItem[]
  /** 改名后实际写入的附件数组（含新 token，供回退时精确恢复） */
  after: AttachmentItem[]
}

function templateKey(tableId: string, fieldId: string) {
  return `attachment-renamer-plugin:${tableId}:${fieldId}`
}

export default function App() {
  const preview = useMemo(() => isPreview(), [])
  const [configuring, setConfiguring] = useState(true)
  const [booted, setBooted] = useState(false)

  const [bases, setBases] = useState<IBaseInfo[]>([])
  const [baseToken, setBaseToken] = useState('')
  const [tables, setTables] = useState<ITableMeta[]>(preview ? PREVIEW_TABLES : [])
  const [tableId, setTableId] = useState(preview ? 'demo' : '')
  const [fields, setFields] = useState<IFieldMeta[]>(preview ? PREVIEW_FIELDS : [])
  const [ctx, setCtx] = useState<BitableContext | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState('')

  // 运行态：所选附件字段 + 规则 + 数据
  const [attachmentFieldId, setAttachmentFieldId] = useState('')
  const [rules, setRules] = useState<RenameRules>(DEFAULT_RULES)
  const [previewRows, setPreviewRows] = useState<PreviewRow[]>([])
  const [undoStack, setUndoStack] = useState<UndoSnapshot[]>([])
  const [applying, setApplying] = useState(false)
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [templateNotice, setTemplateNotice] = useState('')

  // 启动
  useEffect(() => {
    let alive = true
    async function boot() {
      if (preview) {
        if (alive) {
          setConfiguring(false)
          setBooted(true)
          setAttachmentFieldId('fld_files')
        }
        return
      }
      let saved: Awaited<ReturnType<typeof readConfig>> = null
      try {
        saved = await readConfig()
      } catch {
        saved = null
      }
      if (!alive) return

      if (saved) {
        setTableId(saved.tableId)
        setConfiguring(false)
        try {
          const loaded = await loadBoundBitable(saved.tableId, saved.tableName)
          if (!alive) return
          setCtx(loaded)
          setTables(loaded.tables)
          setTableId(loaded.tableId)
          setFields(loaded.fields)
          setLoadFailed(false)
          const firstAttachment = loaded.fields.find((f) => Number(f.type) === FieldType.Attachment)
          if (firstAttachment) setAttachmentFieldId(firstAttachment.id)
        } catch (caught) {
          if (!alive) return
          setFields([])
          setLoadFailed(true)
          setError(caught instanceof Error ? caught.message : String(caught))
        }
      } else {
        setConfiguring(true)
        try {
          const list = await listBases()
          if (alive) setBases(list)
        } catch (caught) {
          if (alive) setError(`读取多维表格列表失败：${caught instanceof Error ? caught.message : String(caught)}`)
        }
      }
      if (alive) setBooted(true)
    }
    void boot()
    return () => { alive = false }
  }, [preview])

  // 配置态：选 base 后加载表
  useEffect(() => {
    let alive = true
    async function loadTables() {
      if (preview || !configuring || !baseToken) return
      try {
        const list = await listTablesInBase(baseToken)
        if (!alive) return
        setTables(list)
        const nextId = list.some((t) => t.id === tableId) ? tableId : list[0]?.id ?? ''
        setTableId(nextId)
        if (nextId) {
          const fieldList = await listFieldsInBase(baseToken, nextId)
          if (alive) setFields(fieldList)
        }
      } catch (caught) {
        if (alive) setError(`读取数据表失败：${caught instanceof Error ? caught.message : String(caught)}`)
      }
    }
    void loadTables()
    return () => { alive = false }
  }, [baseToken, configuring, preview]) // tableId 故意不入依赖

  // 配置态：切表加载字段
  useEffect(() => {
    let alive = true
    async function loadFields() {
      if (preview || !configuring || !baseToken || !tableId) return
      try {
        const fieldList = await listFieldsInBase(baseToken, tableId)
        if (alive) setFields(fieldList)
      } catch (caught) {
        if (alive) setError(`读取字段失败：${caught instanceof Error ? caught.message : String(caught)}`)
      }
    }
    void loadFields()
    return () => { alive = false }
  }, [tableId, baseToken, configuring, preview])

  const attachmentFields = useMemo(
    () => fields.filter((f) => Number(f.type) === FieldType.Attachment),
    [fields],
  )
  const textFields = useMemo(
    () => fields.filter((f) => Number(f.type) === FieldType.Text),
    [fields],
  )

  const handleSaveConfig = useCallback(async () => {
    setError('')
    if (preview) {
      setConfiguring(false)
      return
    }
    if (!baseToken || !tableId) {
      setError('请先选择多维表格和数据表。')
      return
    }
    setSaving(true)
    try {
      const selectedName = tables.find((t) => t.id === tableId)?.name ?? ''
      const ok = await saveConfig({ baseToken, tableId, tableName: selectedName })
      if (!ok) throw new Error('飞书拒绝了配置保存')
      setConfiguring(false)
      const loaded = await loadBoundBitable(tableId, selectedName)
      setCtx(loaded)
      setTables(loaded.tables)
      setTableId(loaded.tableId)
      setFields(loaded.fields)
      setLoadFailed(false)
      const firstAttachment = loaded.fields.find((f) => Number(f.type) === FieldType.Attachment)
      if (firstAttachment) setAttachmentFieldId(firstAttachment.id)
      setResult('配置已保存，插件已固定并绑定该数据表。')
    } catch (caught) {
      setFields([])
      setLoadFailed(true)
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setSaving(false)
    }
  }, [baseToken, tableId, tables, preview])

  const retryBound = useCallback(async () => {
    setError('')
    try {
      const loaded = await loadBoundBitable(tableId || undefined, ctx?.tableName)
      setCtx(loaded)
      setTables(loaded.tables)
      setTableId(loaded.tableId)
      setFields(loaded.fields)
      setLoadFailed(false)
      const firstAttachment = loaded.fields.find((f) => Number(f.type) === FieldType.Attachment)
      if (firstAttachment) setAttachmentFieldId(firstAttachment.id)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }, [tableId, ctx?.tableName])

  /** 加载模板 */
  useEffect(() => {
    if (!attachmentFieldId || !tableId) return
    try {
      const raw = localStorage.getItem(templateKey(tableId, attachmentFieldId))
      if (raw) {
        const saved = JSON.parse(raw) as RenameRules
        setRules({ ...DEFAULT_RULES, ...saved })
        setTemplateNotice('已套用该附件字段上次保存的命名模板')
      } else {
        setTemplateNotice('')
      }
    } catch {
      // ignore
    }
  }, [tableId, attachmentFieldId])

  function saveTemplate() {
    if (!attachmentFieldId) return
    localStorage.setItem(templateKey(tableId, attachmentFieldId), JSON.stringify(rules))
    setTemplateNotice('命名模板已保存在本机浏览器，下次打开自动套用')
  }

  /** 扫描整张表，读取所有附件并生成改名预览 */
  const scanAttachments = useCallback(async () => {
    setError('')
    setResult('')
    setPreviewRows([])
    if (!attachmentFieldId) {
      setError('请先选择要处理的附件字段。')
      return
    }
    if (!rulesHaveEffect(rules)) {
      setError('请至少设置一条命名规则（替换、前后缀、序号或字段入名）。')
      return
    }

    if (preview) {
      // 本地预览：用演示附件生成预览
      const rows: PreviewRow[] = PREVIEW_ATTACHMENTS.map((attachment, index) => {
        const fieldValues = { fld_name: '官网改版', fld_customer: 'Acme', fld_sku: 'SKU-1001' }
        const newName = computeNewName(attachment.name, rules, fieldValues, rules.number.start + index)
        return {
          recordId: `demo-rec-${index}`,
          fieldId: 'fld_files',
          attachment,
          oldName: attachment.name,
          newName,
          changed: newName !== attachment.name,
          fieldValues,
        }
      })
      setPreviewRows(rows)
      setResult(`预览模式：${rows.filter((r) => r.changed).length} 个文件名会变化。`)
      return
    }

    if (!ctx) {
      setError('数据源尚未就绪，请重新配置。')
      return
    }
    setApplying(true)
    try {
      const allRecords = await ctx.getRecords()
      const rows: PreviewRow[] = []
      let sequence = rules.number.start
      for (const record of allRecords) {
        const attachments = await ctx.getAttachments(attachmentFieldId, record.recordId)
        for (const attachment of attachments) {
          const newName = computeNewName(attachment.name, rules, record.fields, sequence)
          rows.push({
            recordId: record.recordId,
            fieldId: attachmentFieldId,
            attachment,
            oldName: attachment.name,
            newName,
            changed: newName !== attachment.name,
            fieldValues: record.fields,
          })
          sequence += 1
        }
      }
      setPreviewRows(rows)
      setResult(`已扫描 ${allRecords.length} 条记录，共 ${rows.length} 个附件，其中 ${rows.filter((r) => r.changed).length} 个文件名会变化。`)
    } catch (caught) {
      setError(`扫描失败：${caught instanceof Error ? caught.message : String(caught)}`)
    } finally {
      setApplying(false)
    }
  }, [attachmentFieldId, rules, ctx, preview])

  /** 执行批量改名。优先直接改 name；失败则下载重传。 */
  const applyRename = useCallback(async () => {
    setError('')
    setResult('')
    const changedRows = previewRows.filter((r) => r.changed)
    if (changedRows.length === 0) {
      setError('没有需要改名的文件。')
      return
    }
    if (preview) {
      setError('当前是本地预览模式，未连接多维表格。请把插件添加到飞书应用中使用。')
      return
    }
    if (!ctx) {
      setError('数据源尚未就绪。')
      return
    }

    setApplying(true)
    setProgress({ done: 0, total: changedRows.length })
    const snapshots: UndoSnapshot[] = []
    let directSuccess = 0
    let reuploadSuccess = 0
    let failed = 0

    // 按 recordId 分组，逐记录处理一个单元格
    const byRecord = new Map<string, PreviewRow[]>()
    for (const row of changedRows) {
      const key = `${row.recordId}|${row.fieldId}`
      const list = byRecord.get(key) ?? []
      list.push(row)
      byRecord.set(key, list)
    }

    try {
      for (const rows of byRecord.values()) {
        const { recordId, fieldId } = { recordId: rows[0].recordId, fieldId: rows[0].fieldId }
        const before = await ctx.getAttachments(fieldId, recordId)
        const nameMap = new Map<string, string>()
        for (const row of rows) nameMap.set(row.attachment.token, row.newName)

        const renamed = before.map((item) => ({
          ...item,
          name: nameMap.get(item.token) ?? item.name,
        }))

        // 策略 A：直接写回同名 token + 新 name
        let ok = false
        try {
          ok = await ctx.setAttachments(fieldId, recordId, renamed)
        } catch {
          ok = false
        }
        let after: AttachmentItem[] = renamed

        if (ok) {
          // 验证 name 是否真的被飞书采纳
          const check = await ctx.getAttachments(fieldId, recordId)
          const accepted = check.some((item) => nameMap.get(item.token) === item.name)
          if (!accepted) ok = false
          else after = check
        }

        if (!ok) {
          // 策略 B：下载 → 用新文件名重新上传 → 写回新 token
          try {
            const tokens = before.map((item) => item.token)
            const urls = await ctx.getAttachmentUrls(tokens, fieldId, recordId)
            const files: File[] = []
            for (let i = 0; i < before.length; i += 1) {
              const item = before[i]
              const response = await fetch(urls[i])
              if (!response.ok) throw new Error(`下载附件失败：HTTP ${response.status}`)
              const blob = await response.blob()
              const newName = nameMap.get(item.token) ?? item.name
              files.push(new File([blob], newName, { type: item.type || blob.type }))
            }
            const newTokens = await ctx.uploadFiles(files)
            after = before.map((item, index) => ({
              ...item,
              token: newTokens[index],
              name: nameMap.get(item.token) ?? item.name,
            }))
            ok = await ctx.setAttachments(fieldId, recordId, after)
            if (ok) reuploadSuccess += rows.length
          } catch (caught) {
            failed += rows.length
            setError(`记录 ${recordId} 改名失败：${caught instanceof Error ? caught.message : String(caught)}`)
          }
        } else {
          directSuccess += rows.length
        }

        if (ok) {
          snapshots.push({ fieldId, recordId, before, after })
        }
        setProgress((p) => ({ ...p, done: p.done + rows.length }))
      }
      setUndoStack(snapshots)
      setResult(
        `改名完成：直接改名 ${directSuccess} 个，重新上传 ${reuploadSuccess} 个${failed ? `，失败 ${failed} 个` : ''}。可点“撤销本次”恢复。`,
      )
      // 改名后刷新预览
      await scanAttachments()
    } catch (caught) {
      setError(`执行失败：${caught instanceof Error ? caught.message : String(caught)}`)
    } finally {
      setApplying(false)
    }
  }, [previewRows, preview, ctx, scanAttachments])

  /** 撤销最近一次改名：把单元格恢复成改名前状态 */
  const undo = useCallback(async () => {
    setError('')
    setResult('')
    if (preview) {
      setError('预览模式无需撤销。')
      return
    }
    if (!ctx) {
      setError('数据源尚未就绪。')
      return
    }
    if (undoStack.length === 0) {
      setError('没有可撤销的操作。')
      return
    }
    setApplying(true)
    let restored = 0
    try {
      for (const snapshot of undoStack) {
        const ok = await ctx.setAttachments(snapshot.fieldId, snapshot.recordId, snapshot.before)
        if (ok) restored += 1
      }
      setUndoStack([])
      setResult(`已撤销 ${restored} 个单元格，文件名恢复到改名前。`)
      await scanAttachments()
    } catch (caught) {
      setError(`撤销失败：${caught instanceof Error ? caught.message : String(caught)}`)
    } finally {
      setApplying(false)
    }
  }, [undoStack, ctx, preview, scanAttachments])

  const updateRule = <K extends keyof RenameRules>(key: K, value: RenameRules[K]) => {
    setRules((previous) => ({ ...previous, [key]: value }))
  }

  if (!booted) {
    return <div className="plugin"><p className="hint">正在读取飞书数据源…</p></div>
  }

  if (loadFailed && !preview) {
    return (
      <div className="plugin">
        <header className="plugin-header">
          <div><h1>附件批量重命名</h1><p>数据源未就绪</p></div>
        </header>
        <section className="card">
          <h2>无法读取已绑定数据表的字段</h2>
          <p className="error">{error}</p>
          <button className="btn btn-primary" onClick={() => void retryBound()}>重新读取</button>
          <p className="hint">如果反复失败，请删除该组件后重新添加，并在添加时选择多维表格和数据表。</p>
        </section>
      </div>
    )
  }

  if (configuring) {
    return (
      <div className="plugin">
        <header className="plugin-header">
          <div>
            <h1>附件批量重命名</h1>
            <p>第一步：选择要处理的多维表格和数据表，保存后插件固定到应用页面</p>
          </div>
          {preview && <span className="badge badge-warn">本地预览模式</span>}
        </header>

        <section className="card">
          <div className="card-title"><span className="step">1</span>选择多维表格</div>
          <select value={baseToken} onChange={(event) => setBaseToken(event.target.value)}>
            <option value="">请选择多维表格</option>
            {bases.map((base) => (
              <option key={base.token} value={base.token}>{base.name}</option>
            ))}
          </select>
          <p className="hint">列表来自当前应用有权限访问的多维表格。</p>
        </section>

        <section className="card">
          <div className="card-title"><span className="step">2</span>选择目标数据表</div>
          <select value={tableId} onChange={(event) => setTableId(event.target.value)} disabled={!baseToken && !preview}>
            {preview && <option value="demo">演示数据表（本地预览）</option>}
            {!preview && tables.map((table) => (
              <option key={table.id} value={table.id}>{table.name}</option>
            ))}
          </select>
          <p className="hint">插件会读取这张表里所有记录的附件字段进行批量改名。</p>
        </section>

        <section className="card">
          <button className="btn btn-primary" onClick={() => void handleSaveConfig()} disabled={saving || (!baseToken && !preview)}>
            {saving ? '保存中…' : '保存配置并添加到页面'}
          </button>
          <p className="hint">保存后插件固定成应用组件并绑定该数据表，以后打开即可直接使用，无需重复添加。</p>
        </section>

        {result && <p className="success">{result}</p>}
        {error && <p className="error">{error}</p>}
      </div>
    )
  }

  const changedCount = previewRows.filter((r) => r.changed).length

  return (
    <div className="plugin">
      <header className="plugin-header">
        <div>
          <h1>附件批量重命名</h1>
          <p>先预览再写回，规则统一，支持字段信息入名与撤销</p>
        </div>
        {preview && <span className="badge badge-warn">本地预览模式</span>}
      </header>

      {error && <p className="error">{error}</p>}
      {result && <p className="success">{result}</p>}

      <section className="card">
        <div className="card-title"><span className="step">1</span>目标数据表（已绑定）</div>
        <div className="bound-table">
          <strong>{ctx?.tableName || tables.find((t) => t.id === tableId)?.name || '已绑定的数据表'}</strong>
          <span className="badge">固定不可修改</span>
        </div>
        <p className="hint">这张表已在添加插件时选定。如需更换，请删除组件后重新添加。</p>
      </section>

      <section className="card">
        <div className="card-title"><span className="step">2</span>选择要处理的附件字段</div>
        {attachmentFields.length === 0 ? (
          <p className="error">当前数据表没有附件字段。请先在多维表格中添加一个“附件”类型的字段。</p>
        ) : (
          <select value={attachmentFieldId} onChange={(event) => { setAttachmentFieldId(event.target.value); setPreviewRows([]) }}>
            <option value="">请选择附件字段</option>
            {attachmentFields.map((field) => (
              <option key={field.id} value={field.id}>{field.name}</option>
            ))}
          </select>
        )}
        <p className="hint">共 {fields.length} 个字段，其中 {attachmentFields.length} 个附件字段可选。</p>
      </section>

      <section className="card">
        <div className="card-title">
          <span className="step">3</span>命名规则
          <button className="btn btn-ghost" onClick={saveTemplate} disabled={!attachmentFieldId}>保存为模板</button>
        </div>
        {templateNotice && <p className="notice">{templateNotice}</p>}

        <div className="rule-block">
          <label className="field-label">查找替换（把原文件名中的文字替换掉）</label>
          {rules.replacements.map((rule, index) => (
            <div className="inline-fields" key={index}>
              <input placeholder="要查找的文字" value={rule.from} onChange={(event) => {
                const next = rules.replacements.map((r, i) => i === index ? { ...r, from: event.target.value } : r)
                updateRule('replacements', next)
              }} />
              <span className="arrow">→</span>
              <input placeholder="替换成" value={rule.to} onChange={(event) => {
                const next = rules.replacements.map((r, i) => i === index ? { ...r, to: event.target.value } : r)
                updateRule('replacements', next)
              }} />
              <button className="btn btn-ghost" onClick={() => updateRule('replacements', rules.replacements.filter((_, i) => i !== index))}>删除</button>
            </div>
          ))}
          <button className="btn btn-ghost" onClick={() => updateRule('replacements', [...rules.replacements, { from: '', to: '' }])}>+ 添加替换规则</button>
        </div>

        <div className="rule-block inline-fields">
          <label>前缀<input placeholder="如：项目A_" value={rules.prefix} onChange={(e) => updateRule('prefix', e.target.value)} /></label>
          <label>后缀<input placeholder="如：_终版" value={rules.suffix} onChange={(e) => updateRule('suffix', e.target.value)} /></label>
        </div>

        <div className="rule-block">
          <label className="checkbox-line">
            <input type="checkbox" checked={rules.number.enabled} onChange={(e) => updateRule('number', { ...rules.number, enabled: e.target.checked })} />
            添加自动序号（按扫描顺序递增）
          </label>
          {rules.number.enabled && (
            <div className="inline-fields">
              <label>起始<input type="number" value={rules.number.start} onChange={(e) => updateRule('number', { ...rules.number, start: Number(e.target.value) || 0 })} /></label>
              <label>位数<input type="number" min={1} max={8} value={rules.number.digits} onChange={(e) => updateRule('number', { ...rules.number, digits: Math.max(1, Number(e.target.value) || 1) })} /></label>
              <label>分隔符<input value={rules.number.separator} onChange={(e) => updateRule('number', { ...rules.number, separator: e.target.value })} /></label>
              <label>位置
                <select value={rules.number.position} onChange={(e) => updateRule('number', { ...rules.number, position: e.target.value as 'before' | 'after' })}>
                  <option value="before">文件名前</option>
                  <option value="after">文件名后</option>
                </select>
              </label>
            </div>
          )}
        </div>

        <div className="rule-block">
          <label className="field-label">字段信息入名（把该记录其他字段的值写进文件名）</label>
          <div className="chip-row">
            {textFields.map((field) => {
              const selected = rules.fieldIds.includes(field.id)
              return (
                <button
                  key={field.id}
                  className={`chip${selected ? ' chip-active' : ''}`}
                  onClick={() => updateRule('fieldIds', selected ? rules.fieldIds.filter((id) => id !== field.id) : [...rules.fieldIds, field.id])}
                >
                  {field.name}
                </button>
              )
            })}
          </div>
          {rules.fieldIds.length > 0 && (
            <div className="inline-fields">
              <label>字段间分隔符<input value={rules.fieldSeparator} onChange={(e) => updateRule('fieldSeparator', e.target.value)} /></label>
            </div>
          )}
        </div>

        <label className="checkbox-line">
          <input type="checkbox" checked={rules.keepExtension} onChange={(e) => updateRule('keepExtension', e.target.checked)} />
          保留文件扩展名（如 .pdf / .jpg）
        </label>
      </section>

      <section className="card">
        <div className="card-title"><span className="step">4</span>预览与确认</div>
        <p className="hint">先扫描整张表生成预览，确认无误后再写回。空白单元格自动跳过。</p>
        <button className="btn btn-primary" onClick={() => void scanAttachments()} disabled={applying || !attachmentFieldId}>
          {applying && previewRows.length === 0 ? '扫描中…' : '扫描并生成预览'}
        </button>

        {previewRows.length > 0 && (
          <>
            <p className="notice">共 {previewRows.length} 个附件，{changedCount} 个会改名。以下为前 20 条预览：</p>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr><th>原文件名</th><th>新文件名</th><th>状态</th></tr>
                </thead>
                <tbody>
                  {previewRows.slice(0, 20).map((row, index) => (
                    <tr key={`${row.recordId}-${row.attachment.token}-${index}`}>
                      <td>{row.oldName}</td>
                      <td>{row.newName}</td>
                      <td>{row.changed ? <span className="tag-changed">改名</span> : <span className="hint">不变</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      <section className="card">
        <div className="card-title"><span className="step">5</span>写回与撤销</div>
        <p className="hint">优先直接改名（快）；若飞书不接受，会自动改为下载后重新上传。全程免费，不消耗任何点数。</p>
        <div className="action-row">
          <button className="btn btn-primary" onClick={() => void applyRename()} disabled={applying || changedCount === 0}>
            {applying ? `处理中 ${progress.done}/${progress.total}` : `确认改名 ${changedCount} 个文件`}
          </button>
          <button className="btn btn-ghost" onClick={() => void undo()} disabled={applying || undoStack.length === 0}>
            撤销本次（{undoStack.length} 个单元格）
          </button>
        </div>
        {applying && (
          <div className="progress"><div style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} /></div>
        )}
      </section>
    </div>
  )
}
