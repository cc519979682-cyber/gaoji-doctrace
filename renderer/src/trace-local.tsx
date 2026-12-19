import React, { useEffect, useRef, useState } from 'react'
import { ArrowLeftRight, ArrowUpRight, FilePlus2, FileSpreadsheet, FileText, GitCompareArrows, LoaderCircle, Search, ShieldCheck, TriangleAlert, X } from 'lucide-react'
import type { Doc, Ver } from './trace'
import { matchDoc, tokens } from './trace-library'

type FileSource = { type: 'file'; path: string; name: string }
type WorkVersion = { type: 'version'; id: number; name: string; seq: number }
type Letter = { type: 'mail'; id: number; name: string }
type Source = FileSource | WorkVersion | Letter
type Pair = [Source | null, Source | null]
export type CompareTarget = { type: 'files' } | WorkVersion | Letter
type Props = {
  target: CompareTarget
  docs: Doc[]
  ask: (command: string, arg?: unknown) => Promise<any>
  paths: (files: File[]) => string[]
  compareFamily: (name?: string) => 'word' | 'excel' | 'pdf' | null
  when: (time: number) => string
  onDismiss: () => void
}

function fileRef(source: Source) {
  return source.type === 'file' ? source : { type: source.type, id: source.id }
}

function describeSource(source: Source) {
  if (source.type === 'version') return '已留存 · V' + source.seq
  if (source.type === 'mail') return '已收来稿'
  return source.path
}

export function LocalCompare({ target, docs, ask, paths, compareFamily, when, onDismiss }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [pair, setPair] = useState<Pair>(target.type === 'mail' ? [null, target] : [target.type === 'version' ? target : null, null])
  const [useHistory, setUseHistory] = useState(target.type === 'mail')
  const [filter, setFilter] = useState('')
  const [docId, setDocId] = useState(0)
  const [versions, setVersions] = useState<Ver[]>([])
  const [versionId, setVersionId] = useState(0)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [over, setOver] = useState<number | null>(null)
  const query = tokens(filter)
  const mail = target.type === 'mail' ? target : null
  const compatible = mail && useHistory ? docs.filter(doc =>
    (!doc.path || compareFamily(doc.fileName || doc.path) === compareFamily(mail.name)) &&
    matchDoc(doc, query)
  ) : []
  const selected = compatible.find(doc => doc.id === docId)
  const match = selected && matchDoc(selected, query)
  const matchedId = match && match!==true ? match.id : 0
  const version = selected && versions.find(v => v.id === versionId && v.doc === selected.id)
  const [base, next] = useHistory
    ? [version ? { type: 'version' as const, id: version.id, name: version.name, seq: version.seq } : null, mail]
    : pair
  const mismatch = base && next && compareFamily(base.name) !== compareFamily(next.name)
  const needsConversion = [base, next].some(item => /\.(doc|dot|xls|xlt|xlsb)$/i.test(item?.name || ''))

  useEffect(() => {
    const modal = dialog.current
    modal?.showModal()
    return () => modal?.close()
  }, [])

  useEffect(() => {
    if (!selected || !mail) return
    let active = true
    setLoading(true)
    setError('')
    ask('versions', selected.id).then((rows: Ver[]) => {
      if (!active) return
      const choices = rows.filter(v => compareFamily(v.name) === compareFamily(mail.name))
      setVersions(choices)
      setVersionId(choices.find(v=>v.id===matchedId)?.id || choices[0]?.id || 0)
      if (!choices.length) setError('这组记录里没有同类型的版本，请选择另一份工作稿。')
    }).catch(e => { if (active) setError(e.message) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [ask, selected?.id, matchedId, mail, compareFamily])

  function chooseDoc(id: number) {
    setDocId(id)
    setVersionId(0)
    setVersions([])
    setLoading(false)
    setError('')
  }

  function setFiles(files: FileSource[], side: number) {
    if (busy || useHistory || !files.length) return
    if (files.length > (target.type === 'files' ? 2 : 1)) {
      setError(target.type === 'files' ? '一次最多选择两份文件。' : '请拖入一份文件与已留存的稿件比较。')
      return
    }
    if (files.some(file => !compareFamily(file.name))) {
      setError('请选择 Excel、Word 或 PDF 文件。')
      return
    }
    setError('')
    if (files.length === 2) setPair([files[0], files[1]])
    else if (side === 0) setPair([files[0], pair[1]])
    else setPair([pair[0], files[0]])
  }

  async function pick(side: number) {
    setBusy(true)
    setError('')
    try {
      const file = await ask('comparePick')
      if (file) setFiles([file], side)
    } catch (e: any) { setError(e.message) }
    finally { setBusy(false) }
  }

  function drop(event: React.DragEvent, side?: number) {
    event.preventDefault()
    event.stopPropagation()
    setOver(null)
    if (busy || useHistory) return
    const files = paths(Array.from(event.dataTransfer.files)).map(path => ({
      type: 'file' as const, path, name: path.split(/[\\/]/).pop() || path,
    }))
    const openSlot = pair.findIndex(item => !item)
    if (side === undefined && openSlot === -1 && files.length !== 2) {
      setError('请将文件拖到需要替换的一侧。')
      return
    }
    setFiles(files, side ?? openSlot)
  }

  async function run(workbench = false) {
    if (busy || (!workbench && (!base || !next || mismatch))) return
    setBusy(true)
    setError('')
    try {
      if (workbench) await ask('compare')
      else if (base && next) await ask('compare', [fileRef(base), fileRef(next)])
      onDismiss()
    } catch (e: any) { setError(e.message) }
    finally { setBusy(false) }
  }

  function slot(source: Source | null, side: number) {
    const label = side ? '对照文件' : '基准文件'
    const Icon = !source ? FilePlus2 : compareFamily(source.name) === 'excel' ? FileSpreadsheet : FileText
    const details = source && describeSource(source)
    const content = <>
      <span className="local-role">{label}</span>
      <Icon/>
      <strong title={source?.name}>{source?.name || '选择' + label}</strong>
      <small title={details || undefined}>{details || '或将文件拖到这里'}</small>
    </>
    if (source && source.type !== 'file') return <div className="local-slot fixed">{content}</div>
    return <button className={'local-slot' + (over === side ? ' over' : '')}
      disabled={busy} aria-label={'选择' + label} onClick={() => pick(side)}
      onDragOver={e => { e.preventDefault(); setOver(side) }} onDragLeave={() => setOver(null)}
      onDrop={e => drop(e, side)}>{content}</button>
  }

  return <dialog ref={dialog} className="local-dialog" aria-labelledby="local-title"
    onCancel={e => { e.preventDefault(); if (!busy) onDismiss() }}
    onDrop={e => drop(e)} onDragOver={e => e.preventDefault()}>
    <div className="spread local-heading">
      <h2 id="local-title">{mail ? '来稿比对' : '双稿比对'}</h2>
      <button className="minor" disabled={busy} aria-label="关闭比对窗口" onClick={onDismiss}><X/></button>
    </div>
    {mail && <div className="local-incoming">
      <div><small>本次来稿</small><h3>{mail.name}</h3></div>
      <button className="minor" disabled={busy} onClick={() => {
        setUseHistory(!useHistory)
        setPair([null, mail])
        chooseDoc(0)
      }}>{useHistory ? '从电脑选择文件' : '从版本历史选择'}</button>
    </div>}
    {useHistory ? <div className="local-history">
      <label>搜索工作稿
        <span className="local-search"><Search/><input type="search" value={filter} disabled={busy} autoFocus
          placeholder="搜文件、路径、版本备注" onChange={e => { setFilter(e.target.value); chooseDoc(0) }}/></span>
      </label>
      <label>对照工作稿
        <select value={selected?.id || ''} disabled={busy || !compatible.length} title={selected?.path}
          onChange={e => chooseDoc(Number(e.target.value))}>
          <option value="">{compatible.length ? '请选择工作稿' : '没有找到同类型工作稿'}</option>
          {compatible.map(doc => <option key={doc.id} value={doc.id}>
            {doc.name}{doc.deletedAt != null ? '（已删除）' : ''}{doc.path ? '　' + doc.path : '（手动整理）'}
          </option>)}
        </select>
      </label>
      <label>对照版本
        <select disabled={busy || loading || !versions.length} value={version?.id || ''}
          onChange={e => { setVersionId(Number(e.target.value)); setError('') }}>
          {!versions.length && <option value="">{loading ? '正在读取版本…' : '请先选择工作稿'}</option>}
          {versions.map(v => <option key={v.id} value={v.id}>V{v.seq}　{when(v.mtime)}　{v.note || v.name}</option>)}
        </select>
      </label>
    </div> : <>
      <p className="local-hint">{target.type === 'files' ? '选择两份 Excel、两份 Word 或两份 PDF，也可同时拖入两个文件。' : '请选择与留存稿件同类型的文件。'}</p>
      <div className="local-pair">
        {slot(base, 0)}
        <button className="local-swap" aria-label="交换顺序" title="交换顺序" disabled={busy || (!base && !next)}
          onClick={() => { setError(''); setPair([next, base]) }}><ArrowLeftRight/></button>
        {slot(next, 1)}
      </div>
    </>}
    {(error || mismatch) && <div className="warning" role="alert"><TriangleAlert/>{error || '文件类型不同，请选择同为 Excel、Word 或 PDF 的两份文件。'}</div>}
    {needsConversion && <p className="local-hint">此格式需要通过本机 LibreOffice 转换副本后比对。</p>}
    <div className="local-foot">
      {target.type === 'files'
        ? <button className="minor" disabled={busy} onClick={() => run(true)}>打开文档比对工作台<ArrowUpRight/></button>
        : <small><ShieldCheck/>仅在本机比对</small>}
      <button disabled={busy} onClick={onDismiss}>取消</button>
      <button className="primary" disabled={busy || !base || !next || !!mismatch} onClick={() => run()}>
        {busy ? <LoaderCircle className="spin"/> : <GitCompareArrows/>}开始比对
      </button>
    </div>
  </dialog>
}
