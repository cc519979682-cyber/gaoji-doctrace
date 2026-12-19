import { ChevronDown, ChevronRight, Files, ShieldCheck, TriangleAlert, LoaderCircle } from 'lucide-react'
import type { Doc } from './trace'

export type Hint = { id:number, name:string, seq:number, note:string, labels?:string[] }
export const tokens = (query:string) => normalize(query).trim().split(/\s+/).filter(Boolean)
const normalize = (text:string) => text.normalize('NFKC').toLowerCase()

// 文件夹、文件名可以和同一版的备注组合搜索，不把不同版本的几个字拼成一次命中。
export function matchDoc(doc:Doc, words:string[]): Hint | true | undefined {
  if (!words.length) return true
  const main = normalize([doc.name, doc.path, doc.fileName,...(doc.oldPaths||[])].join(' '))
  const more = words.filter(word => !main.includes(word))
  if (!more.length) return true
  return doc.historyHints?.find(h => {
    const text = normalize([h.name,h.note,...(h.labels||[])].join(' '))
    return more.every(word => text.includes(word))
  })
}

export const scopes = [
  ['all', '全部文档'], ['multi', '多个版本'], ['same', '内容重复'],
  ['tag', '有标记'], ['note', '有备注'], ['move','待核对改名'], ['manual', '手动整理'],
] as const

export function inScope(doc:Doc, scope:string) {
  switch(scope) {
    case 'multi': return doc.count > 1
    case 'same': return !!doc.sameGroup
    case 'note': return doc.historyHints?.some(h => !!h.note)
    case 'tag': return doc.historyHints?.some(h => !!h.labels?.length)
    case 'move': return !!doc.possibleMoves?.length
    case 'manual': return !doc.path
    default: return true
  }
}

type Filters = { type:string, scope:string }
export const defaults:Filters = {type:'',scope:'all'}
export function FiltersBar({filters, setFilters, formats, docs}:{
  filters:Filters, setFilters:(value:Filters)=>void, formats:{id:string,title:string}[], docs:Doc[]
}) {
  return <div className="history-filters">
    <label className={'select'+(filters.type?' applied':'')}>
      <select aria-label="文件类型" value={filters.type} onChange={e=>setFilters({...filters,type:e.target.value})}>
        <option value="">全部类型</option>
        {formats.map(f=><option value={f.id} key={f.id}>{f.title}</option>)}
      </select><ChevronDown/>
    </label>
    <label className={'select'+(filters.scope!=='all'?' applied':'')}>
      <select aria-label="历史筛选" value={filters.scope} onChange={e=>setFilters({...filters,scope:e.target.value})}>
        {scopes.map(([id,label])=><option value={id} key={id}>{label} · {docs.filter(d=>inScope(d,id)).length}</option>)}
      </select><ChevronDown/>
    </label>
  </div>
}

export function SameFiles({others, choose}:{others:Doc[],choose:(id:number)=>void}) {
  if(!others.length)return null
  return <details className="same-files">
    <summary><Files/>另有 {others.length} 份工作稿与最新版内容相同<ChevronRight/></summary>
    <p>按最近留存的完整文件核对，未读取 NAS 当前内容。点击路径查看历史。</p>
    <div>{others.map(d=><button key={d.id} onClick={()=>choose(d.id)}>
      <span><b>{d.name}</b>　V{d.count}<small>{d.path}</small></span><ChevronRight/>
    </button>)}</div>
  </details>
}

type Issue = { name:string, problem:string, doc?:number, id?:number, seq?:number }
export type Audit = { phase:'idle'|'running'|'complete'|'cancelled'|'failed', done?:number, total?:number, finished?:number, errors?:number, issues?:Issue[], message?:string }
export function AuditBox({status,run,open}:{status?:Audit,run:(cmd:string)=>void,open:(issue:Issue)=>void}) {
  const running=status?.phase==='running', bad=status?.phase==='failed'||!!status?.errors
  const done = status?.phase==='complete'
  const Icon=running?LoaderCircle:bad?TriangleAlert:ShieldCheck
  return <div className={'vault-audit'+(bad?' problem':'')}>
    <div className="spread">
      <b><Icon className={running?'spin':''}/>历史库校验</b>
      <button onClick={()=>run(running?'cancelAudit':'audit')}>{running?'停止校验':done?'重新校验':'校验历史库'}</button>
    </div>
    <p role="status">
      {running?(status.total?'已核对 '+status.done+' / '+status.total+' 份副本':'正在检查历史索引…')
        :done?new Date(status.finished!).toLocaleTimeString('zh-CN',{hour12:false})+'　已检查索引及 '+status.done+' 份去重副本'+(bad?'，'+status.errors+' 份需要复核':'，未发现异常')
        :status?.phase==='failed'?status.message:status?.phase==='cancelled'?'已停止，本次未完成全部校验。'
        :'检查索引和每份本地副本的大小、SHA-256 及已有 MD5。只读，不访问原件。'}
    </p>
    {running&&<progress aria-label="校验进度" value={status.total?status.done:undefined} max={status.total||1}/>}
    {!!status?.issues?.length&&<>
      <p>每份异常副本列出一条例子，最多显示 20 份。请保留历史库并检查独立备份。</p>
      {status.issues.map((item,i)=><button key={i} disabled={!item.id} className="minor" onClick={()=>open(item)}>
        {item.problem}　{item.name} {item.seq?'V'+item.seq:''}{item.id&&<ChevronRight/>}
      </button>)}
    </>}
  </div>
}
