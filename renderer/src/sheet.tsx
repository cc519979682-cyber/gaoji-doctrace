import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowLeftRight, ArrowRight, CheckCircle2, ChevronLeft, ChevronRight,
  CircleAlert, Download, FileSpreadsheet, Info, LoaderCircle, RefreshCw, Search, ShieldCheck,
  Table2, TriangleAlert, X,
} from 'lucide-react'
import './sheet.css'

type Mode = 'auto' | 'address' | 'key'
type Settings = { mode: Mode; keyColumn: string; headerRow: string; reverse: boolean }
type Kind = 'value' | 'formula' | 'row' | 'column' | 'sheet'
type Entry = {
  sheet: string
  kind: Kind
  action: 'add' | 'remove' | 'edit' | 'move'
  beforeRef: string
  afterRef: string
  before: string
  after: string
  delta?: string
  key?: string
  label?: string
}
type Amount = { sheet: string; label: string; before: string; after: string; delta: string }
type Result = { changes: Entry[]; sheets: string[]; warnings: string[]; amounts: Amount[]; alignment: string }
type Popup = 'notes' | 'amounts' | Entry
type Names = [string, string]
type Request = 'info' | 'compare' | 'export'
declare global {
  interface Window {
    sheet: { call: (cmd: Request, arg?: object) => Promise<{ value?: unknown; error?: string }> }
  }
}

async function call<T>(command: Request, arg?: object): Promise<T> {
  const response = await window.sheet.call(command, arg)
  if (response.error) throw new Error(response.error)
  return response.value as T
}

const labels = { all: '全部', value: '数值与文本', formula: '公式', row: '行', column: '列', sheet: '工作表' }
const categories = Object.keys(labels) as (keyof typeof labels)[]
const actionLabels = { add: '新增', remove: '删除', edit: '修改', move: '移动' }
const units = { value: '内容', formula: '公式', row: '行', column: '列', sheet: '工作表' }
const pageSize = 50
const number = new Intl.NumberFormat('zh-CN')
const describe = (e: unknown) => e instanceof Error ? e.message : '操作未完成，请重试。'

function actionName(row: Entry) {
  return actionLabels[row.action] + units[row.kind]
}

function deltaClass(value?: string) {
  if (value?.startsWith('+')) return 'increase'
  if (value?.startsWith('-')) return 'decrease'
  return ''
}

function changeLocation(row: Entry) {
  if (row.beforeRef && row.afterRef && row.beforeRef !== row.afterRef)
    return row.beforeRef + ' → ' + row.afterRef
  return row.beforeRef || row.afterRef
}

function changeMatches(row: Entry, query: string) {
  return [row.sheet, row.key, row.label, row.beforeRef, row.afterRef, row.before, row.after, row.delta, actionName(row)]
    .some(value => value?.toLowerCase().includes(query))
}

function AmountList({ amounts }: { amounts: Amount[] }) {
  return <table className="amount-table">
    <thead><tr><th>工作表与金额项</th><th>基准</th><th>对照</th><th>增减</th></tr></thead>
    <tbody>
      {amounts.map((amount, index) => <tr key={index}>
        <td>{amount.sheet}<small>{amount.label}</small></td>
        <td>{amount.before || '—'}</td>
        <td>{amount.after || '—'}</td>
        <td className={deltaClass(amount.delta)}>{amount.delta || '—'}</td>
      </tr>)}
    </tbody>
  </table>
}

function ChangeDetail({ row, names }: { row: Entry; names: Names }) {
  return <>
    <p className="detail-location">{[row.sheet, row.key, row.label].filter(Boolean).join('　·　')}</p>
    <div className="detail-pair">
      {names.map((name, i) => <section key={i}>
        <b>{i ? '对照' : '基准'}　{(i ? row.afterRef : row.beforeRef) || '—'}</b>
        <small>{name}</small>
        <pre>{(i ? row.after : row.before) || '—'}</pre>
      </section>)}
    </div>
    {row.delta && <p>增减　<strong className={deltaClass(row.delta)}>{row.delta}</strong></p>}
  </>
}

function Details({ value, model, names, dismiss }: {
  value: Popup; model: Result; names: Names; dismiss: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const title = value === 'notes' ? '比对说明' : value === 'amounts' ? '金额明细' : actionName(value)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return <dialog ref={ref} onCancel={dismiss} aria-labelledby="detail-title">
    <header><h2 id="detail-title">{title}</h2><button aria-label="关闭" onClick={dismiss}><X /></button></header>
    <div className="dialog-scroll">
      {value === 'notes' ? <>
        <h3>对齐依据</h3><p className="explanation">{model.alignment}</p>
        <p>数值和公式按工作簿中的存储内容比对。公式结果取自文件中的缓存，核对汇总金额时请检查是否已重新计算并保存。日期可能显示为 Excel 序号。</p>
        {!!model.warnings.length && <>
          <h3>需核对的项目</h3>
          <ul>{model.warnings.map((text, i) => <li key={i}>{text}</li>)}</ul>
        </>}
      </> : value === 'amounts' ? <>
        <AmountList amounts={model.amounts} />
        <p>金额分项列示，增减按对照减基准计算。公式金额取自文件缓存。</p>
      </> : <ChangeDetail row={value} names={names} />}
    </div>
  </dialog>
}

function Summary({ model, sheet, open }: { model: Result; sheet: string; open: (value: Popup) => void }) {
  const amounts = sheet ? model.amounts.filter(item => item.sheet === sheet) : model.amounts
  const first = amounts[0]
  const showWarnings = model.warnings.length > 0
  return <div className="summary">
    <button aria-label="比对说明" className={'notes' + (showWarnings ? ' warn' : '')} onClick={() => open('notes')} title={model.alignment}>
      {showWarnings ? <TriangleAlert /> : <Info />}
      <span>{showWarnings ? model.warnings[0] : model.alignment}</span>
      <b>{showWarnings ? model.warnings.length + ' 条提示' : '比对说明'}</b>
      <ChevronRight />
    </button>
    {first && <button className="amount" aria-label="金额明细" onClick={() => open('amounts')}>
      <span title={first.sheet + ' · ' + first.label}>{first.sheet} · {first.label}</span>
      <b title={first.before}>{first.before || '—'}</b><ArrowRight /><b title={first.after}>{first.after || '—'}</b>
      <strong title={first.delta} className={deltaClass(first.delta)}>{first.delta}</strong>
      {model.amounts.length > 1 && <small>共 {model.amounts.length} 项</small>}<ChevronRight />
    </button>}
  </div>
}

function Changes({ model, names }: { model: Result; names: Names }) {
  const [sheet, setSheet] = useState('')
  const [kind, setKind] = useState<Kind | 'all'>('all')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [popup, setPopup] = useState<Popup | null>(null)
  const query = search.trim().toLowerCase()
  const subset = useMemo(() => {
    const totals = { all: 0, value: 0, formula: 0, row: 0, column: 0, sheet: 0 }
    const rows: Entry[] = []
    for (const row of model.changes) {
      if (sheet && row.sheet !== sheet) continue
      if (query && !changeMatches(row, query)) continue
      totals.all++
      totals[row.kind]++
      if (kind === 'all' || kind === row.kind) rows.push(row)
    }
    return { rows, totals }
  }, [model, sheet, kind, query])
  const pages = Math.ceil(subset.rows.length / pageSize)
  const visible = subset.rows.slice(page * pageSize, (page + 1) * pageSize)
  const filtered = sheet || query || kind !== 'all'
  const table = useRef<HTMLDivElement>(null)
  useEffect(() => { table.current?.scrollTo(0, 0) }, [sheet, query, kind, page])
  function clearFilters() {
    setSearch('')
    setSheet('')
    setKind('all')
    setPage(0)
  }
  return <>
    <Summary model={model} sheet={sheet} open={setPopup} />
    <section className="filters">
      <div className="categories" role="group" aria-label="差异类型">
        {categories.map(k => <button key={k} aria-label={labels[k]} aria-pressed={k === kind}
          onClick={() => { setKind(k); setPage(0) }}>
          {labels[k]}<span>{number.format(subset.totals[k])}</span>
        </button>)}
      </div>
      <select aria-label="筛选工作表" title={sheet || '所有工作表'} value={sheet}
        onChange={e => { setSheet(e.target.value); setPage(0) }}>
        <option value="">所有工作表</option>
        {model.sheets.map(s => <option key={s} value={s}>{s}</option>)}
      </select>
      <label className="search"><Search /><input aria-label="搜索差异" type="search" placeholder="搜索编号、位置或内容"
        value={search} onChange={e => { setSearch(e.target.value); setPage(0) }} /></label>
    </section>
    {!visible.length ? <div className="empty">
      {filtered ? <><Search /><h2>没有符合条件的差异</h2><button onClick={clearFilters}>清除筛选</button></>
        : <><CheckCircle2 /><h2>比对范围内未发现差异</h2><p>已核对 {model.sheets.length} 张工作表，请留意比对说明。</p></>}
    </div> : <div className="grid" ref={table}>
      <table className="sheet-results" aria-label="Excel 差异明细">
        <colgroup>
          <col className="type-col" /><col className="where-col" /><col className="key-col" />
          <col /><col /><col className="delta-col" /><col className="detail-col" />
        </colgroup>
        <thead><tr>
          <th>类型</th><th>工作表 / 位置</th><th>编号 / 项目</th>
          <th>基准内容</th><th>对照内容</th><th className="delta">增减</th><th aria-label="明细" />
        </tr></thead>
        <tbody>
          {visible.map((row, index) => <tr key={index} onDoubleClick={() => setPopup(row)}>
            <td><span className={'type ' + row.action}>{actionName(row)}</span></td>
            <td><span className="cut" title={row.sheet}>{row.sheet}</span>
              <small className="reference">{changeLocation(row)}</small></td>
            <td><span className="cut" title={row.key || row.label}>{row.key || row.label || '—'}</span>
              {row.key && row.label && <small className="cut" title={row.label}>{row.label}</small>}</td>
            <td><div title={row.before} className="value old">{row.before || '—'}</div></td>
            <td><div title={row.after} className="value new">{row.after || '—'}</div></td>
            <td className={'delta ' + deltaClass(row.delta)}>{row.delta || '—'}</td>
            <td><button aria-label="查看明细" title="查看明细" onClick={() => setPopup(row)}><ChevronRight /></button></td>
          </tr>)}
        </tbody>
      </table>
    </div>}
    <footer>
      <span aria-live="polite">{filtered ? '筛选后 ' + number.format(subset.rows.length) + ' 条，' : ''}共 {number.format(model.changes.length)} 条差异</span>
      <span className="footnote">公式结果取自文件缓存　·　报告包含全部差异</span>
      {pages > 1 && <div className="pager">
        <button disabled={page === 0} aria-label="上一页" onClick={() => setPage(page - 1)}><ChevronLeft /></button>
        <form onSubmit={e => {
          e.preventDefault()
          const value = Number(new FormData(e.currentTarget).get('page'))
          if (Number.isInteger(value) && value > 0 && value <= pages) setPage(value - 1)
        }}>
          <input key={page} type="number" name="page" aria-label="页码" min="1" max={pages} defaultValue={page + 1} required />
          <span> / {pages}</span>
        </form>
        <button disabled={page + 1 >= pages} aria-label="下一页" onClick={() => setPage(page + 1)}><ChevronRight /></button>
      </div>}
    </footer>
    {popup && <Details value={popup} model={model} names={names} dismiss={() => setPopup(null)} />}
  </>
}

const initial: Settings = { mode: 'auto', headerRow: '', keyColumn: '', reverse: false }

function App() {
  const [sources, setSources] = useState<Names | null>(null)
  const [model, setModel] = useState<Result | null>(null)
  const [settings, setSettings] = useState(initial)
  const [compared, setCompared] = useState(initial)
  const [busy, setBusy] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')
  const [notification, setNotification] = useState('')
  const locked = useRef(false)
  const disabled = busy || exporting
  const pending = model && (settings.mode !== compared.mode || settings.headerRow !== compared.headerRow ||
    settings.mode === 'key' && settings.keyColumn !== compared.keyColumn)
  const names: Names = !sources ? ['', ''] : settings.reverse ? [sources[1], sources[0]] : sources

  async function run(options: Settings) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setError('')
    setNotification('')
    setSettings(options)
    setModel(null)
    try {
      if (!sources) {
        const fileInfo = await call<{ names: Names }>('info')
        setSources(fileInfo.names)
      }
      const result = await call<Result>('compare', {
        mode: options.mode,
        reverse: options.reverse,
        ...(options.mode === 'key' && { keyColumn: options.keyColumn.toUpperCase() }),
        ...(options.mode !== 'address' && options.headerRow && { headerRow: Number(options.headerRow) }),
      })
      setCompared(options)
      setModel(result)
    } catch (e) {
      setError(describe(e))
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  useEffect(() => { void run(initial) }, [])
  useEffect(() => {
    if (!notification) return
    const timer = setTimeout(() => setNotification(''), 7500)
    return () => clearTimeout(timer)
  }, [notification])

  async function saveReport() {
    if (locked.current || !model || pending) return
    locked.current = true
    setExporting(true)
    setNotification('')
    try {
      const path = await call<string | undefined>('export')
      if (path) setNotification('已导出全部差异　' + path)
    } catch (e) {
      setNotification('导出失败　' + describe(e))
    } finally {
      locked.current = false
      setExporting(false)
    }
  }

  return <main>
    <header className="heading">
      <div className="brand"><FileSpreadsheet /><h1>Excel 比对</h1></div>
      <div className="files">
        <div><small>基准文件</small><b title={names[0]}>{names[0] || '读取中…'}</b></div>
        <button aria-label="交换顺序" title="交换顺序并重新比对" disabled={!sources || disabled || !!pending}
          onClick={() => run({ ...settings, reverse: !settings.reverse })}><ArrowLeftRight /></button>
        <div><small>对照文件</small><b title={names[1]}>{names[1] || '读取中…'}</b></div>
      </div>
      <button className="primary" disabled={!model || !!pending || disabled} onClick={saveReport}>
        {exporting ? <LoaderCircle className="spin" /> : <Download />}导出 Excel 报告
      </button>
    </header>
    <form className="options" onSubmit={e => { e.preventDefault(); void run(settings) }}>
      <label><Table2 />对齐方式
        <select aria-label="对齐方式" disabled={disabled} value={settings.mode}
          onChange={e => setSettings({ ...settings, mode: e.target.value as Mode })}>
          <option value="auto">自动识别</option>
          <option value="address">按单元格地址</option>
          <option value="key">指定编号列</option>
        </select>
      </label>
      {settings.mode === 'key' &&
        <label>编号列<input aria-label="编号列" placeholder="如 B" title="基准工作表中的编号列字母"
          autoFocus type="text" pattern="[A-Za-z]{1,3}" maxLength={3} required disabled={disabled}
          value={settings.keyColumn} onChange={e => setSettings({ ...settings, keyColumn: e.target.value.toUpperCase() })} /></label>}
      {settings.mode !== 'address' &&
        <label>表头行<input aria-label="表头行" placeholder="自动" type="number" min={1} max={1048576}
          disabled={disabled} value={settings.headerRow}
          onChange={e => setSettings({ ...settings, headerRow: e.target.value })} /></label>}
      <button aria-label="重新比对" className={pending ? 'primary' : ''} disabled={disabled}><RefreshCw />重新比对</button>
      <div className="local"><ShieldCheck />本机只读比对</div>
    </form>
    {busy ? <div className="empty" role="status"><LoaderCircle className="spin" /><h2>正在比对工作簿…</h2></div>
      : error ? <div className="empty problem" role="alert"><CircleAlert /><h2>比对未完成</h2><p>{error}</p></div>
        : model && (pending ? <div className="empty"><Table2 /><h2>对齐方式已调整</h2>
          <p>{settings.mode === 'key' ? '指定基准工作表中存放项目编号的列，' : ''}点击「重新比对」查看差异。</p></div>
          : <Changes model={model} names={names} />)}
    {notification && <div className="notice" role="status">
      <span>{notification}</span><button aria-label="关闭提示" onClick={() => setNotification('')}><X /></button>
    </div>}
  </main>
}

createRoot(document.getElementById('root')!).render(<App />)
