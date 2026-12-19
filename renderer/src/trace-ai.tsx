import { useEffect, useRef, useState } from 'react'
import { ChevronDown, CircleAlert, LoaderCircle, Settings2, Sparkles, X } from 'lucide-react'

type Ask = (command: string, argument?: unknown) => Promise<any>
export type AIState = {
  baseURL: string
  model: string
  enabled: boolean
  hasKey: boolean
  available: boolean
}
export type AITarget = {
  type: 'version' | 'mail'
  id: number
  name: string
  doc?: number
  seq?: number
  note?: string
}
type Preview = { kind: 'note' | 'mail'; evidence: string }
type WorkDoc = {id:number; name:string; path:string; deletedAt:number|null}
type VersionChoice = {id:number; seq:number; note:string}

function describeError(value: unknown) {
  return value instanceof Error ? value.message : '操作未完成，请重试。'
}

export function AISettings({ state, ask, onChange, onRetry, loadError }: {
  state: AIState | null
  ask: Ask
  onChange: (value: AIState) => void
  onRetry: () => void
  loadError: string
}) {
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [baseURL, setBaseURL] = useState('')
  const [model, setModel] = useState('')
  const [apiKey, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const locked = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  function edit() {
    setBaseURL(state?.baseURL || '')
    setModel(state?.model || '')
    setKey('')
    setError('')
    setEditing(true)
    setRemoving(false)
  }
  function dismiss() {
    setEditing(false)
    setRemoving(false)
    setError('')
    setKey('')
  }
  async function update(command: 'aiSave' | 'aiClear', argument?: object) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setError('')
    try {
      const next: AIState = await ask(command, argument)
      onChange(next)
      if (mounted.current) dismiss()
    } catch (e) {
      if (mounted.current) setError(describeError(e))
    } finally {
      locked.current = false
      if (mounted.current) setBusy(false)
    }
  }

  const unavailable = state && !state.available
  return <section className="ai-settings" aria-labelledby="ai-settings-title">
    <div className="spread wrap">
      <div className="ai-setting-heading"><h3 id="ai-settings-title">AI 辅助</h3>
        <span className={'ai-status'+(state?.enabled?' on':'')}>{state?.enabled?'已启用':state?.hasKey?'已暂停':'本地模式'}</span>
      </div>
      {state && !editing && !removing && <div className="row wrap">
        {state.hasKey && <button disabled={busy || Boolean(unavailable && !state.enabled)} onClick={()=>update('aiSave', {baseURL:state.baseURL, model:state.model, enabled:!state.enabled})}>{state.enabled?'暂停 AI':'启用 AI'}</button>}
        <button disabled={busy || !!unavailable} onClick={edit}><Settings2/>{state.hasKey?'编辑配置':'配置 API'}</button>
        {state.hasKey && <button className="minor" disabled={busy} onClick={()=>{setError('');setRemoving(true)}}>移除配置</button>}
      </div>}
    </div>
    {state?.enabled ? <p>当前模型　{state.model}。生成版本备注或来稿分析时，可以先查看发送给模型的内容。</p>
      : <p>监控、留版和 MD5 快查均在本机运行。配置 API 后，可按需生成版本备注和来稿分析。</p>}
    {unavailable && <p className="warn">系统密钥存储暂不可用。恢复后可配置 API。</p>}
    {loadError && <div className="ai-feedback" role="alert"><CircleAlert/>{loadError}<button className="minor" onClick={onRetry}>重试</button></div>}
    {editing && <form className="ai-config-form" onSubmit={e=>{
      e.preventDefault()
      update('aiSave', {baseURL:baseURL.trim(), model:model.trim(), ...(apiKey.trim()?{apiKey:apiKey.trim()}:{}), enabled:true})
    }}>
      <label>API 地址<input type="url" required autoFocus disabled={busy} value={baseURL} placeholder="https://api.example.com/v1" spellCheck={false} onChange={e=>setBaseURL(e.target.value)}/></label>
      <small>使用兼容 OpenAI Chat Completions 的服务地址。</small>
      <div className="ai-config-fields">
        <label>模型名称<input required disabled={busy} value={model} placeholder="服务商提供的模型 ID" spellCheck={false} onChange={e=>setModel(e.target.value)}/></label>
        <label>API 密钥<input type="password" required={!state?.hasKey} autoComplete="off" disabled={busy} value={apiKey} placeholder={state?.hasKey?'留空以使用已保存的密钥':'输入 API 密钥'} onChange={e=>setKey(e.target.value)}/></label>
      </div>
      <div className="ai-form-actions"><button type="button" disabled={busy} onClick={dismiss}>取消</button><button className="primary" disabled={busy}>保存并启用</button></div>
    </form>}
    {removing && <div className="ai-remove"><p>移除后，需要重新填写 API 配置才能使用 AI。</p><div className="row">
      <button disabled={busy} onClick={dismiss}>取消</button><button disabled={busy} onClick={()=>update('aiClear')}>确认移除</button>
    </div></div>}
    {error && <div className="ai-feedback" role="alert"><CircleAlert/>{error}</div>}
  </section>
}

function MailBaseline({docs, ask, disabled, value, onChange}:{
  docs:WorkDoc[]
  ask:Ask
  disabled:boolean
  value:number|null|undefined
  onChange:(version:number|null|undefined)=>void
}) {
  const [filter,setFilter] = useState('')
  const [docId,setDocId] = useState<number | null>(null)
  const [versions,setVersions] = useState<VersionChoice[]>([])
  const [loading,setLoading] = useState(false)
  const [error,setError] = useState('')
  const [attempt,setAttempt] = useState(0)
  const manual = value !== undefined
  const query = filter.trim().toLowerCase()
  const choices = docs.filter(doc=>doc.id===docId || !query || (doc.name+' '+doc.path).toLowerCase().includes(query))

  useEffect(()=>{
    if (!manual || docId===null) return
    let active = true
    setError('')
    setLoading(true)
    ask('versions', docId).then((rows: VersionChoice[])=>{
      if (!active) return
      setVersions(rows)
      if (rows.length) onChange(rows[0].id)
      else setError('这份工作稿还没有可供对照的版本。')
    }).catch(e=>{if(active)setError(describeError(e))})
      .finally(()=>{if(active)setLoading(false)})
    return ()=>{active=false}
  },[manual, docId, ask, onChange, attempt])

  function chooseDoc(id:number|null) {
    setDocId(id)
    setVersions([])
    setError('')
    onChange(null)
  }
  return <div className="ai-baseline">
    <label>对照方式<select disabled={disabled} value={manual?'manual':'auto'} onChange={e=>{
      setDocId(null);setVersions([]);setError('');setFilter('')
      onChange(e.target.value==='manual'?null:undefined)
    }}>
      <option value="auto">使用本机核对结果</option><option value="manual">手动选择工作稿</option>
    </select></label>
    {manual && <div className="ai-baseline-fields">
      <label>搜索工作稿<input type="search" value={filter} disabled={disabled} placeholder="文件名或路径" onChange={e=>setFilter(e.target.value)}/></label>
      <label>对照工作稿<select disabled={disabled || !docs.length} value={docId ?? ''} onChange={e=>chooseDoc(e.target.value?Number(e.target.value):null)}>
        <option value="">{docs.length?(choices.length?'请选择工作稿':'没有符合条件的工作稿'):'历史库中暂无工作稿'}</option>
        {choices.map(doc=><option value={doc.id} key={doc.id}>{doc.name}{doc.deletedAt!=null?'（已删除）':''}{doc.path?'　'+doc.path:'（手动整理）'}</option>)}
      </select></label>
      {docId!==null && <label>对照版本<select disabled={disabled || loading || !versions.length} value={value ?? ''} onChange={e=>onChange(Number(e.target.value))}>
        {!versions.length && <option value="">{loading?'正在读取版本…':'暂无版本'}</option>}
        {versions.map(v=><option key={v.id} value={v.id}>V{v.seq}{v.note?'　'+v.note:''}</option>)}
      </select></label>}
    </div>}
    {error && <div className="ai-feedback" role="alert"><CircleAlert/>{error}<button className="minor" onClick={()=>setAttempt(n=>n+1)}>重试</button></div>}
  </div>
}

export function AIDialog({ target, state, docs, ask, onDismiss, onSaved }: {
  target: AITarget
  state: AIState
  docs: WorkDoc[]
  ask: Ask
  onDismiss: () => void
  onSaved: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const alive = useRef(true)
  const working = useRef(false)
  const generating = useRef(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [phase, setPhase] = useState<'preview' | 'ready' | 'sending' | 'result' | 'saving'>('preview')
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  // undefined uses the local match, null waits for a manual selection.
  const [baseVersionId, setBaseVersionId] = useState<number|null|undefined>(undefined)
  const isNote = target.type === 'version'
  const endpoint = (()=>{try{return new URL(state.baseURL).host}catch{return state.baseURL}})()

  useEffect(() => {
    const element = dialog.current
    alive.current = true
    element?.showModal()
    return () => {
      alive.current = false
      if (generating.current) {
        generating.current = false
        void ask('aiCancel', {type:target.type, id:target.id}).catch(()=>{})
      }
      element?.close()
    }
  }, [target.type, target.id, ask])

  useEffect(() => {
    let active = true
    setError('')
    setPreview(null)
    setResult('')
    setPhase('preview')
    if (baseVersionId===null) return
    ask('aiPreview', {type:target.type, id:target.id, ...(baseVersionId?{baseVersionId}:{})}).then((value: Preview) => {
      if (!active) return
      if (value?.kind !== (isNote?'note':'mail') || !value.evidence) throw new Error('暂时没有可分析的摘录。')
      setPreview(value)
      setPhase('ready')
    }).catch(e=>{if(active)setError(describeError(e))})
    return () => { active = false }
  }, [target.type, target.id, isNote, attempt, ask, baseVersionId])

  async function generate() {
    if (!preview || working.current) return
    working.current = true
    generating.current = true
    setPhase('sending')
    setError('')
    try {
      const text = await ask('aiGenerate', {type:target.type, id:target.id, ...(baseVersionId?{baseVersionId}:{}), evidence:preview.evidence})
      if (!alive.current) return
      if (typeof text !== 'string' || !text.trim()) throw new Error('模型返回了空结果，请重试。')
      setResult(text.trim())
      setPhase('result')
    } catch (e) {
      if (alive.current) {
        setError(describeError(e))
        setPhase('ready')
      }
    } finally {
      working.current = false
      generating.current = false
    }
  }
  async function saveNote() {
    if (!isNote || working.current || !result.trim() || result.length>80) return
    working.current = true
    setPhase('saving')
    setError('')
    try {
      await ask('note', {id:target.id, label:result.trim()})
      if (alive.current) onSaved()
    } catch (e) {
      if (alive.current) {
        setError(describeError(e))
        setPhase('result')
      }
    } finally {
      working.current = false
    }
  }

  const showingResult = phase==='result' || phase==='saving'
  const evidence = preview && <pre aria-label="待发送摘录" className="ai-evidence">{preview.evidence}</pre>
  return <dialog ref={dialog} className="ai-dialog" aria-labelledby="ai-dialog-title"
    onCancel={e=>{e.preventDefault();if(phase!=='saving')onDismiss()}}>
    <header className="ai-dialog-header"><div><h2 id="ai-dialog-title">{isNote?'AI 版本备注':'AI 来稿分析'}</h2>
      <p>{isNote?'V'+target.seq+'　':''}{target.name}</p></div>
      <button aria-label="关闭 AI 窗口" disabled={phase==='saving'} onClick={onDismiss}><X/></button></header>
    <div className="ai-dialog-body">
      {!isNote && <MailBaseline docs={docs} ask={ask} value={baseVersionId} onChange={setBaseVersionId} disabled={phase==='sending'}/>}
      {phase==='preview' && baseVersionId!==null && !error && <div className="ai-wait" role="status"><LoaderCircle className="spin"/>正在本机准备摘录…</div>}
      {preview && <><p className="ai-recipient">接收服务　<b>{endpoint}</b>　·　{state.model}</p>
        {showingResult ? <details><summary>查看已发送的摘录<ChevronDown/></summary>{evidence}</details>
          : <div className="ai-preview"><h3>待发送摘录</h3>{evidence}</div>}
      </>}
      {phase==='sending' && <div className="ai-wait" role="status"><LoaderCircle className="spin"/>等待模型返回结果…</div>}
      {showingResult && (isNote ? <div className="ai-result">
        {target.note && <div className="ai-old-note"><h3>原备注</h3><p>{target.note}</p></div>}
        <label>版本备注草稿<textarea value={result} maxLength={80} disabled={phase==='saving'} onChange={e=>setResult(e.target.value)}/></label>
        <small className={result.length>80?'warn':''}>{result.length} / 80 字{result.length>80?'，请精简后保存':''}</small>
      </div> : <div className="ai-result"><h3>来稿分析结果</h3><div className="ai-analysis-text" aria-label="来稿分析结果">{result}</div></div>)}
      {error && <div className="ai-feedback" role="alert"><CircleAlert/>{error}</div>}
    </div>
    <div className="ai-dialog-actions">
      <button disabled={phase==='saving'} onClick={onDismiss}>{phase==='sending'?'取消请求':showingResult?'关闭':'取消'}</button>
      {phase==='preview' && error && <button onClick={()=>setAttempt(n=>n+1)}>重新准备摘录</button>}
      {phase==='ready' && <button className="primary" onClick={generate}><Sparkles/>发送到 API</button>}
      {showingResult && isNote && <button className="primary" disabled={phase==='saving' || !result.trim() || result.length>80}
        onClick={saveNote}>{target.note?'替换原备注':'保存为版本备注'}</button>}
    </div>
  </dialog>
}
