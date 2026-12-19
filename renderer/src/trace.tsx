import React,{useState,useRef,useEffect,useMemo} from 'react'
import {createRoot} from 'react-dom/client'
import {ArrowDownWideNarrow,ArrowRight,ArrowUpRight,ChevronDown,ChevronLeft,ChevronRight,Copy,FilePlus2,FileText,FolderPlus,FolderOpen,GitCompareArrows,HardDrive,Hash,History,Inbox,Layers3,LoaderCircle,MailCheck,MonitorCog,Plus,Power,RefreshCw,RotateCcw,Search,ShieldCheck,Sparkles,Tag,Trash2,TriangleAlert,X} from 'lucide-react'
import {AIDialog, AISettings, type AIState, type AITarget} from './trace-ai'
import {LocalCompare, type CompareTarget} from './trace-local'
import {AuditBox, FiltersBar, SameFiles, defaults, inScope, matchDoc, tokens, type Hint, type Audit} from './trace-library'
import './trace.css'
import {versionMenu,closeVersionMenu} from './version-menu'

declare const __APP_VERSION__: string
type Source={formats?:string[],path:string,role:string,state:string,message:string,degraded?:boolean}
type Move={event:number,firstVersion:number,oldDoc:number,newDoc:number,oldHead:number,newHead:number,oldPath:string,newPath:string,oldCount:number,newCount:number,sameBytes:number}
export type Doc={fileName?:string,mtime:number,deletedAt:number|null,canRestore?:boolean,id:number,path:string,name:string,count:number,latest:number,saved:number,summary:string,note:string,historyHints?:Hint[],sameGroup?:number,oldPaths?:string[],possibleMoves?:Move[],canRollback?:boolean}
export type Ver={md5:string|null,doc:number,id:number,seq:number,name:string,mtime:number,saved:number,note:string,labels?:string[],size:number,summary:string}
type Hit={name?:string,id:number,seq:number,doc:number,kind:string,score:number,summary:string,atLatest:number,vsLatest:string}
type Mail={exactMailCount:number,md5:string|null,lastReceived:number|null,id:number,name:string,path:string,hits:Hit[],seen:number,saved:number,mtime:number}
type HashIndex={total:number,pending:number,running:boolean}
type HashHit={type:'version'|'mail',id:number,doc:number|null,seq:number|null,latestSeq:number|null,name:string,path:string,mtime:number,saved:number,size:number,deletedAt:number|null,samePath:boolean}
type HashResult={md5:string,sha?:string,name?:string,path?:string,size?:number,mtime?:number,ms:number,hits:HashHit[],pending:number}
type PeekState={autoBadge:boolean,cadHints:boolean,shortcut:string,shortcutRegistered:boolean,supported:boolean}
type Model={audit?:Audit,hashIndex?:HashIndex,dir:string,bytes:number,docs:Doc[],roots:Source[],mail:Mail[],problems:{name:string,error:string}[]}
const bridge=(window as any).trace
const ask=async(cmd:string,arg?:any)=>{
  const {value,error}=await bridge.call(cmd,arg)
  if(error)throw Error(error)
  return value
}
const empty:Model={docs:[],mail:[],roots:[],problems:[],dir:'',bytes:0}
const pad=(i:number)=>String(i).padStart(2,'0')
function when(t:number,full=false){
  if(!Number.isFinite(t))return '时间未知'
  const d=new Date(t)
  return d.getFullYear()+'/'+pad(d.getMonth()+1)+'/'+pad(d.getDate())+'  '+pad(d.getHours())+':'+pad(d.getMinutes())+(full?':'+pad(d.getSeconds()):'')
}
const space=(n:number)=>n>=1024**3?(n/1024**3).toFixed(2)+' GB':n>=1024**2?(n/1024**2).toFixed(1)+' MB':Math.ceil(n/1024)+' KB'
const vref=(id:number)=>({type:'version',id})
const drawing=(name:string)=>/\.(dwg|dxf)$/i.test(name)
const drawingSize=(n:number)=>n<1024?n+' B':n<1024**2?(n/1024).toFixed(1)+' KB':(n/1024**2).toFixed(2)+' MB'
const exactSize=(n:number)=>n.toLocaleString('zh-CN')+' 字节'
const fileName=(p:string)=>p.split(/[\\/]/).pop()||p
const categories=[
  {id:'word',title:'Word',extensions:'doc docx docm dot dotx dotm'},
  {id:'excel',title:'Excel',extensions:'xls xlsx xlsm xlsb xlt xltx xltm'},
  {id:'pdf',title:'PDF',extensions:'pdf'},
  {id:'ppt',title:'PPT',extensions:'ppt pptx pptm pps ppsx ppsm pot potx potm'},
  {id:'cad',title:'CAD',extensions:'dwg dxf dwt dwf dwfx dgn'}
]
const allFormats=categories.map(x=>x.id)
const groupByExt=new Map(categories.flatMap(({id,extensions})=>extensions.split(' ').map(ext=>[ext,id] as const)))
const extension=(s?:string)=>/\.([a-z\d]+)$/i.exec(s||'')?.[1]?.toLowerCase()||''
const slim=(s:string)=>groupByExt.has(extension(s))?s.slice(0,s.lastIndexOf('.')):s
const originalName=(x:Doc|Mail)=>('fileName' in x && x.fileName)||fileName(x.path||x.name)
function compareFamily(name?:string){
  const kind=groupByExt.get(extension(name))
  return kind==='word'||kind==='excel'||kind==='pdf' ? kind : null
}
const pairAllowed=(a?:string,b?:string)=>!!compareFamily(a)&&compareFamily(a)===compareFamily(b)
const formatLabel=(formats=['docx'])=>formats.map(id=>categories.find(x=>x.id===id)?.title||id.toUpperCase()).join('、')
const listPageSize=40, historyBatch=30

function FormatPicker({formats,onChange}:{formats:string[],onChange:(next:string[])=>void}){
  return <div className="formats" role="group" aria-label="新文件夹监控类型">
    <span>新文件夹监控类型</span>
    {categories.map(({id,title,extensions})=><label key={id} title={'.'+extensions.split(' ').join('、.')}>
      <input type="checkbox" checked={formats.includes(id)} onChange={e=>onChange(e.target.checked?[...formats,id]:formats.filter(x=>x!==id))}/>{title}
    </label>)}
    {!formats.length&&<small className="warn">至少选一项</small>}
  </div>
}
const kindNames={exact:'完全相同',text:'文字相同',similar:'相似来稿',possible:'待核对'}
function Badge({hit}:{hit?:Hit}){return <span className={'badge '+(hit?.kind||'none')}>{hit?kindNames[hit.kind]:'暂无匹配'}</span>}
function FileIcon({name}:{name:string}){
  const ext=extension(name)
  return <span className={'wfile '+(groupByExt.get(ext)||'')}><FileText size={26} strokeWidth={1.65}/><b>{groupByExt.has(ext)?ext.toUpperCase():'文件'}</b></span>
}

function Illustration(){
  return <svg className="art" viewBox="0 0 390 240" fill="none" aria-hidden="true">
    <defs><pattern id="grid" width="18" height="18" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="#8fd1c4" opacity=".24"/></pattern>
    <linearGradient id="page" x2="0.15" y2="1"><stop stopColor="#ffffff"/><stop offset="1" stopColor="#e4f4ed"/></linearGradient></defs>
    <path fill="url(#grid)" d="M0 0h390v240H0z"/>
    <g stroke="#9be8ca" opacity=".25"><circle cx="218" cy="125" r="111"/><circle cx="218" cy="125" r="144"/><circle cx="218" cy="125" r="172"/></g>
    <g transform="translate(115 35) rotate(-13 68 85)"><rect width="124" height="155" rx="11" fill="#77c1ac" stroke="#aee9d5"/></g>
    <g transform="translate(142 33) rotate(-3 64 88)"><rect width="129" height="161" rx="10" fill="#c4e9d8" stroke="#e7fff3"/></g>
    <g transform="translate(170 37) rotate(9 61 82)">
    <rect width="130" height="164" rx="11" fill="url(#page)"/>
    <rect x="20" y="22" width="45" height="8" rx="4" fill="#15584e"/>
    <path d="M21 49h86M21 64h69M21 79h85M21 110h55M21 125h81M21 140h55" stroke="#a9cfc3" strokeWidth="5" strokeLinecap="round"/>
    <rect x="19" y="88" width="91" height="10" rx="2" fill="#f8ce78"/></g>
    <path d="M24 177h27q12 0 12-12v-59q0-12 12-12h53" stroke="#b3e4ce" strokeWidth="2" strokeDasharray="4 5"/>
    <circle cx="63" cy="132" r="5" fill="#f7c665"/><circle cx="24" cy="177" r="4" fill="#c4e9d8"/>
    <circle cx="289" cy="167" r="40" fill="#f8ca73" stroke="#165448" strokeWidth="4"/>
    <path d="M271 155a21 21 0 1 1-2 20M270 144v12h12M289 154v14l10 5" stroke="#194e46" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"/>
    <path d="M328 42v19m-9-9h18M94 46v14m-7-7h14" stroke="#f8d98a" strokeWidth="2.7" strokeLinecap="round"/>
  </svg>
}

function Home({act,picker}){
  return <div className="home">
    <div className="hero"><div className="copy">
      <div className="kicker"><span/> 文档版本管理</div>
      <h1>找回每一稿，看清每一处改动。</h1>
      <p>照常编辑和保存，稿迹发现文件有变化就会在本机留版。</p>
      <div className="row"><button className="gold" onClick={()=>act('file')}><FilePlus2/>添加工作稿</button>
      <button className="ghost" onClick={()=>act('work')}><FolderPlus/>监控文件夹</button></div>
    </div><Illustration/></div>
    {picker}
    <h2 className="subhead">已有文件怎么处理</h2>
    <div className="two">
      <button className="task" onClick={()=>act('incoming')}><span className="tile"><Inbox/></span><span><strong>核对同事的来稿</strong><small>查找重复文件和文字相似的 DOCX。</small></span><ChevronRight/></button>
      <button className="task" onClick={()=>act('group')}><span className="tile sand"><Layers3/></span><span><strong>整理已有的多个版本</strong><small>把同一文档的旧稿按时间排成一组。</small></span><ChevronRight/></button>
    </div>
    <button className="drop" onClick={()=>act('compare')}><GitCompareArrows/><span>也可以直接比较两个文件</span><small>Excel、Word、PDF</small><ArrowUpRight/></button>
    <div className="privacy"><ShieldCheck/>历史副本保存在本机。添加监控不会改名、移动或覆盖你的原件。</div>
  </div>
}

function DeletedInfo({doc,versions,act,busy,target}){
  const [picked,setPicked]=useState(target||0)
  const version=versions.find(v=>v.id===picked)||versions[0]
  return <section className="deleted-info">
    <strong><Trash2/>发现时间　<time>{when(doc.deletedAt,true)}</time></strong>
    <p>记录的是发现文件缺失的时间。移动或改名也可能触发提醒。已保留全部历史版本，不会自动写回。</p>
    {!doc.canRestore&&<p className="warn">原监控已停用，仍可将副本保存到其他位置。</p>}
    {version&&<div className="restore-row">
      <div className="select"><select aria-label="恢复版本" value={version.id} onChange={e=>setPicked(Number(e.target.value))}>
        {versions.map((v,i)=><option key={v.id} value={v.id}>V{v.seq}{!i?'（最新）':'　'}{when(v.mtime,true)}{v.note?'　'+v.note:''}</option>)}
      </select><ChevronDown/></div>
      <button className="primary" disabled={busy||!doc.canRestore} onClick={()=>act('restoreOriginal',{doc:doc.id,id:version.id})}><RotateCcw/>恢复到原位置</button>
      <button disabled={busy} onClick={()=>act('restore',vref(version.id))}><Copy/>另存副本</button>
    </div>}
  </section>
}

function DrawingFile({doc}:{doc:Doc}){
  const [info,setInfo]=useState<{mtime:number,size:number}|null>()
  const [tick,setTick]=useState(0)
  useEffect(()=>{
    let alive=true
    setInfo(undefined)
    if(doc.canRollback)ask('drawingStat',doc.id).then(value=>{if(alive)setInfo(value)}).catch(()=>{if(alive)setInfo(null)})
    return ()=>{alive=false}
  },[doc.id,doc.canRollback,doc.mtime,doc.latest,tick])
  return <div className="drawing-file">
    <b>当前文件</b>
    {!doc.canRollback?'未监控，保留已有记录':info===undefined?'正在读取文件信息…':info?
      <><span>修改于 <time>{when(info.mtime,true)}</time></span><span title={exactSize(info.size)}>{drawingSize(info.size)}</span></>:
      '原路径暂不可用，仍可另存历史副本'}
    {doc.canRollback&&<button className="minor" title="刷新当前文件信息" aria-label="刷新当前文件信息" onClick={()=>setTick(n=>n+1)}><RefreshCw/></button>}
  </div>
}
function Versions({doc,versions,act,busy,target,aiEnabled,others}){
  useEffect(()=>()=>closeVersionMenu(),[doc.id])
  const isDrawing=drawing(originalName(doc))
  const [ascending,setAscending]=useState(false)
  // Only change the presentation order. Keep the canonical seq, id and head from SQLite.
  const shown:Ver[]=isDrawing&&ascending?[...versions].reverse():versions
  const restore=(v:Ver)=>act('rollback',{doc:doc.id,id:v.id,head:versions[0]?.id})
  function menu(e:React.MouseEvent,v:Ver,i:number,tagsOnly=false) {
    e.preventDefault()
    if(busy)return
    const latest=versions[0],base=i?v:versions[1]
    versionMenu({
      event:e,version:v,current:!i,tagsOnly,
      tag:(label,add)=>act('tag',{doc:doc.id,id:v.id,label,add}),
      restore:!drawing(v.name)&&i>0&&doc.canRollback?()=>restore(v):undefined,
      note:drawing(v.name)?()=>act('note',v):undefined,
      copy:()=>act('restore',vref(v.id)),
      compare:base&&pairAllowed(base.name,latest.name)?()=>act('compare',[vref(base.id),vref(latest.id)]):undefined,
    })
  }
  const deleted=doc.deletedAt!=null
  const [base,setBase]=useState(target||0)
  const [other,setOther]=useState(0)
  const [expanded,setExpanded]=useState(historyBatch)
  const targetIndex=target?shown.findIndex(v=>v.id===target):-1
  const limit=Math.max(expanded,targetIndex+1)
  const focused=useRef<HTMLDivElement>(null)
  useEffect(()=>{if(targetIndex>=0)focused.current?.scrollIntoView({block:'center'})},[target,targetIndex])
  const comparable=useMemo(()=>{
    const counts=new Map<string,number>()
    for(const v of versions){
      const family=compareFamily(v.name)
      if(family)counts.set(family,(counts.get(family)||0)+1)
    }
    return versions.filter(v=>(counts.get(compareFamily(v.name)||'')||0)>1)
  },[versions])
  const right=comparable.find(v=>v.id===other)||comparable[0]
  const candidates=comparable.filter(v=>pairAllowed(v.name,right?.name))
  const left=candidates.find(v=>v.id===base&&v.id!==right.id)||candidates.find(v=>v.id!==right.id)
  function select(v,set,choices,label){return <div className="select"><select aria-label={label} value={v?.id||''} onChange={e=>set(Number(e.target.value))}>
    {choices.map(x=><option key={x.id} value={x.id} disabled={set===setBase&&x.id===right.id}>V{x.seq}　{!doc.path&&extension(x.name).toUpperCase()+'　'}{x.labels?.length?x.labels.join(' · ')+'　':''}{x.note||when(x.mtime)}</option>)}
  </select><ChevronDown/></div>}
  return <div className={deleted?'detail deleted':'detail'}>
    <div className="dochead">
      <div className="spread"><span className="label">{deleted?'已删除文件':doc.path?'工作文档':'手动整理'}　/　{extension(originalName(doc)).toUpperCase()}　/　{doc.count} 个版本</span>
      {!deleted&&doc.path&&<div className="row doc-tools">
        <button className="minor" disabled={busy} title="校验最新版内容后，在文件资源管理器中选中" onClick={()=>act('locate',vref(doc.latest))}><FolderOpen/>定位原件</button>
        {compareFamily(doc.path)&&<button className="minor" onClick={()=>act('open',doc.id)}>打开原件<ArrowUpRight/></button>}
      </div>}</div>
      <h2>{doc.name}</h2>
      <div className="original-path">{deleted&&<small>原路径</small>}<p className="path" title={doc.path}>{doc.path||'已按导入时的文件修改时间排序，不自动监控'}</p></div>
      {!!doc.oldPaths?.length&&<details className="past-names"><summary>曾用名及位置 · {doc.oldPaths.length}</summary>
        {doc.oldPaths.map((p:string,i:number)=><p key={i}>{p}</p>)}</details>}
      {doc.possibleMoves?.map((m:Move)=><div key={m.event+'-'+m.firstVersion} className="move-check">
        <b>这是同一份文件吗？</b>
        <p>{m.sameBytes?'两份文件交接时的内容相同':'文件编号相同，内容有变化'}，请核对路径。接上历史会保留两边的版本，原件不变。</p>
        <p>原来 · {m.oldCount} 版　{m.oldPath}</p><p>现在 · {m.newCount} 版　{m.newPath}</p>
        <div className="row"><button disabled={busy} onClick={()=>act('joinMove',m)}>核对并接上历史</button>
          <button className="minor" disabled={busy} onClick={()=>act('dismissMove',m)}>分开保留</button></div>
      </div>)}
      {deleted&&<DeletedInfo doc={doc} versions={versions} act={act} busy={busy} target={target}/>}
      {isDrawing&&doc.path&&!deleted&&<DrawingFile doc={doc}/>}
      <SameFiles others={others} choose={id=>act('doc',id)}/>
      {left&&right&&<div className="pair">{select(left,setBase,candidates,'基准版本')}<ArrowRight/>{select(right,setOther,comparable,'目标版本')}
        <button className="primary" disabled={left.id===right.id} onClick={()=>act('compare',[vref(left.id),vref(right.id)])}><GitCompareArrows/>比较</button></div>}
    </div>
    <div className={isDrawing?'timeline drawing-history':'timeline'}>
      {isDrawing&&<div className="drawing-order">
        <b>图纸历史</b><span>最新留版仅指最后一次收录</span>
        {versions.length>1&&<button onClick={()=>{setAscending(!ascending);setExpanded(historyBatch)}}><ArrowDownWideNarrow/>{ascending?'最早优先':'最新优先'}</button>}
      </div>}
      {shown.slice(0,limit).map((v,index)=>{
        const i=ascending&&isDrawing?versions.length-1-index:index
        const cad=drawing(v.name)
        const latest=cad?v.id===doc.latest:i===0
        return <div key={v.id} data-seq={v.seq} onContextMenu={e=>menu(e,v,i)} ref={index===targetIndex?focused:null} className={'version '+(latest?'current':'')+(index===targetIndex?' focused':'')}>
        {cad?<div className="row drawing-head">
          <strong>V{v.seq}</strong>{latest&&<span className="badge">最新留版</span>}
          <time title={'留版时间 · 文件修改于 '+when(v.mtime,true)}>留版于 {when(v.saved,true)}</time>
          <small title={exactSize(v.size)}>{drawingSize(v.size)}</small></div>:<>
        <span className="dot"/><div className="row"><strong>V{v.seq}</strong>{!i&&<span className="badge">{doc.path?'最近留存':'末稿'}</span>}<time title="文件修改时间">{when(v.mtime,true)}</time><small>{space(v.size)}</small></div>
        </>}
        {!!v.labels?.length&&<div className="version-tags">{v.labels.map((label:string)=><span key={label}>{label}</span>)}</div>}
        {v.note&&<h4>{v.note}</h4>}{!doc.path&&<p>{v.name}</p>}
        {!cad&&<p>{v.summary}</p>}
        <div className="links">
          <button onClick={e=>menu(e,v,i,true)} disabled={busy}><Tag/>标记版本</button>
          {!cad&&i>0&&doc.canRollback&&<button onClick={()=>restore(v)} disabled={busy}><RotateCcw/>恢复到这一版</button>}
          <button onClick={()=>act('note',v)}><Tag/>{v.note?'编辑备注':'添加备注'}</button>
          {aiEnabled&&!cad&&<button onClick={()=>act('ai',{...vref(v.id),doc:doc.id,name:v.name,seq:v.seq,note:v.note})}><Sparkles/>AI 版本备注</button>}
          <button className={cad?'drawing-copy':undefined} title={cad?'另存为新文件，不覆盖原图或已有文件':undefined} onClick={()=>act('restore',vref(v.id))}><Copy/>另存副本</button>
          <button title={v.md5||'查找相同文件'} onClick={()=>act('quick',{ref:vref(v.id)})}><Hash/>MD5 快查</button>
          {compareFamily(v.name)&&<button onClick={()=>act('localCompare',{type:'version',id:v.id,name:v.name,seq:v.seq})}><GitCompareArrows/>与外部文件比较</button>}
          {i>0&&pairAllowed(v.name,versions[0].name)&&<button onClick={()=>act('compare',[vref(v.id),vref(versions[0].id)])}><GitCompareArrows/>与最近一版比较</button>}
        </div>
      </div>})}
      {versions.length>limit&&<button onClick={()=>setExpanded(limit+historyBatch)}>查看更多版本（还剩 {versions.length-limit} 个）<ChevronDown/></button>}
      {isDrawing&&<div className="drawing-safe"><ShieldCheck/>另存副本不会覆盖原图或已有文件</div>}
      {!deleted&&versions.length===1&&doc.path&&<div className="tip">这份工作稿已经留存。继续在原文件中修改并保存，下一版会出现在这里。</div>}
    </div>
  </div>
}
function Digest({md5,act}){
  return <div className="md5-digest"><b>MD5</b><code className="md5-value">{md5}</code>
    <button className="minor" aria-label="复制 MD5" title="复制 MD5" onClick={()=>act('copyMD5',md5)}><Copy/></button>
  </div>
}

function HashRow({hit,act,mail,docs}:{hit:HashHit,act:Function,mail?:Mail,docs?:Doc[]}){
  const incoming=hit.type==='mail'
  const latest=!incoming&&hit.seq===hit.latestSeq
  const deleted=hit.deletedAt!=null
  const source=incoming?'已收来稿':deleted?'已删除文件':hit.path?'工作稿':'手动整理'
  const ref={type:hit.type,id:hit.id}
  const original=hit.path&&!deleted&&(incoming||latest)
  const doc=docs?.find(d=>d.id===hit.doc)
  return <article className={'md5-hit'+(mail?' matchbox':'')}>
    <div className="md5-category">
      <span className={'badge '+(deleted?'possible':incoming?'text':'')}>{source}</span>
      {hit.samePath&&<b>{incoming?'此路径以前收过':'已收录此文件'}</b>}
      {!incoming&&<b>V{hit.seq}　{latest?'最新版':'当前最新 V'+hit.latestSeq}</b>}
      {!incoming&&doc&&doc.name!==hit.name&&<small>{doc.name}</small>}
    </div>
    <h3>{hit.name}</h3>
    {hit.path&&<p className="md5-path" title={hit.path}>{hit.path}</p>}
    <div className="md5-times">
      {incoming&&<time>接收　{when(hit.saved,true)}</time>}
      <time>修改　{when(hit.mtime,true)}</time>
      {hit.deletedAt!=null&&<time>发现删除　{when(hit.deletedAt,true)}</time>}
      <small>{space(hit.size)}</small>
    </div>
    <div className="md5-actions">
      {original&&<button className="primary" onClick={()=>act('locate',ref)}><FolderOpen/>定位原件</button>}
      <button onClick={()=>act('hashTarget',hit)}>{incoming?'查看来稿':'查看历史'}<ChevronRight/></button>
      <button className="minor" onClick={()=>act('restore',ref)}><Copy/>另存副本</button>
      {mail&&doc&&!latest&&pairAllowed(originalName(doc),mail.name)&&<button className="minor" onClick={()=>act('compare',[vref(doc.latest),{type:'mail',id:mail.id}])}><GitCompareArrows/>与 V{doc.count} 比较</button>}
    </div>
  </article>
}

function HashRows({items,act,docs}:{items:HashHit[],act:Function,docs:Doc[]}){
  const [limit,setLimit]=useState(8)
  return <div className="md5-rows">
    {items.slice(0,limit).map(h=><HashRow key={h.type+h.id} hit={h} act={act} docs={docs}/>)}
    {items.length>limit&&<button className="minor" onClick={()=>setLimit(limit+12)}>显示更多（还剩 {items.length-limit} 条）<ChevronDown/></button>}
  </div>
}

function HashPage({data,result,looking,error,act}){
  const [input,setInput]=useState(result&&!result.sha?result.md5:'')
  const index:HashIndex|undefined=data.hashIndex
  const hits:HashHit[]=result?.hits||[]
  const others=hits.filter(h=>!h.samePath),same=hits.filter(h=>h.samePath)
  const submit=()=>act('quick',{md5:input.trim()})
  return <div className="md5-page">
    <div className="md5-drop">
      <span className="tile"><Hash/></span>
      <div><h3>拖入一个文件，查找相同内容</h3><p>支持任意文件类型。只在本机核对，不保存所选文件。</p></div>
      <button className="primary" disabled={looking} onClick={()=>{setInput('');act('quick',{})}}><FolderOpen/>选择文件</button>
    </div>
    <div className="md5-form" role="search">
      <label><Search/><input aria-label="MD5" value={input} spellCheck={false} placeholder="或粘贴 32 位 MD5 值，按回车查询" onChange={e=>setInput(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing)submit()}}/></label>
      <button onClick={submit} disabled={looking}>查询</button>
    </div>
    <div className="md5-scope">
      <span>查找范围　版本历史、已删除文件和已收来稿</span>
      {index&&<span>{index.pending?(index.running?'正在建立索引':'索引未完成')+'，还剩 '+index.pending+' 项':'已索引 '+index.total+' 项'}</span>}
    </div>
    {looking?<p className="md5-progress" role="status"><LoaderCircle className="spin"/>正在计算校验值并查找本机记录…</p>:
      error?<p className="md5-error" role="alert"><TriangleAlert/>{error}</p>:
      result&&<div className="md5-result">
        <div className="md5-summary">
          {result.name&&<><h3>{result.name}</h3>{result.path&&<p className="md5-path">{result.path}</p>}</>}
          <Digest md5={result.md5} act={act}/>
          <div className="md5-times">
            {result.mtime!=null&&<time>修改　{when(result.mtime,true)}</time>}
            {result.size!=null&&<small>{space(result.size)}</small>}
            <small>{result.sha?'已核对 MD5 和 SHA-256':'仅按 MD5 值匹配'}</small>
            <small>{result.ms<1?'<1':Math.round(result.ms)} 毫秒</small>
          </div>
        </div>
        {!result.sha&&result.pending>0&&<div className="warning"><TriangleAlert/>查询时有 {result.pending} 项尚未建立 MD5 索引。索引完成后请重新查询，也可直接拖入文件核对。</div>}
        {others.length?<><h3 className="md5-heading">{result.sha?'相同文件':'MD5 匹配'}　{others.length} 条记录</h3>
          <HashRows key={result.md5+'other'} items={others} act={act} docs={data.docs}/></>:
          <div className="md5-empty">{same.length?'没有找到其他路径的匹配记录。':'在本机版本历史、已删除文件和已收来稿中没有找到'+(result.sha?'其他相同文件。':'匹配的 MD5。')}</div>}
        {!!same.length&&<><h3 className="md5-heading">同一路径　{same.length} 条记录<small>不计为其他副本</small></h3>
          <HashRows key={result.md5+'same'} items={same} act={act} docs={data.docs}/></>}
      </div>}
  </div>
}

function Letter({item,docs,act,revision,aiEnabled}){
  const ref={type:'mail',id:item.id}
  const [lookup,setLookup]=useState<HashResult|null>(null)
  const [error,setError]=useState('')
  useEffect(()=>{
    let active=true
    ask('hashLookup',{ref:{type:'mail',id:item.id}}).then(r=>{
      if(active){setLookup(r);setError('')}
    }).catch(e=>{if(active){setLookup(null);setError(e.message)}})
    return ()=>{active=false}
  },[item.id,item.saved,revision])
  const md5=lookup?.md5||item.md5
  const hits=lookup?.hits.filter(h=>h.type!=='mail'||h.id!==item.id)||[]
  const distinct=hits.filter(h=>!h.samePath)
  const others=item.hits.filter(h=>{
    if(lookup)return h.kind!=='exact'&&!hits.some(x=>x.doc===h.doc)
    return !error?h.kind!=='exact':h.kind!=='exact'||!docs.some(d=>d.id===h.doc&&d.path===item.path)
  })
  const docx=extension(item.name)==='docx'
  return <div className="detail letter">
    <div className="dochead"><div className="spread wrap"><span className="label">收到于　{when(item.saved,true)}</span>
      <div className="row">{item.path&&<button className="minor" onClick={()=>act('locate',ref)}><FolderOpen/>定位本次来稿</button>}<button className="minor" onClick={()=>act('recheck',item.id)}><RefreshCw/>重新核对</button></div></div>
      <h2>{item.name}</h2><p className="path" title={item.path}>{item.path}</p>
      <div className="md5-inline">
        {md5?<Digest md5={md5} act={act}/>:!error&&<small>正在获取 MD5…</small>}
        <button className="minor" onClick={()=>act('quick',{ref})}>MD5 快查<ArrowUpRight/></button>
      </div>
      {item.lastReceived!=null&&<p className="previous-receipt">该路径相同文件已于 {when(item.lastReceived,true)} 核对过</p>}
    </div>
    <div className="letterbody">
      {(compareFamily(item.name)||aiEnabled)&&<div className="row wrap local-mail-actions">
        {compareFamily(item.name)&&<button onClick={()=>act('localCompare',{...ref,name:item.name})}><GitCompareArrows/>与工作稿比较</button>}
        {aiEnabled&&<button onClick={()=>act('ai',{...ref,name:item.name})}><Sparkles/>AI 来稿分析</button>}
      </div>}
      {error&&<p className="md5-error" role="alert"><TriangleAlert/>{error}</p>}
      {!!hits.length&&<>
        <div className="md5-heading">
          <b>{distinct.length?'找到 '+distinct.length+' 条相同文件记录':'同一路径的记录'}</b>
          {hits.length>1&&<button className="minor" onClick={()=>act('quick',{ref})}>查看全部 {hits.length} 条<ChevronRight/></button>}
        </div>
        <HashRow hit={distinct[0]||hits[0]} act={act} mail={item} docs={docs}/>
      </>}
      {lookup&&!hits.length&&!others.length&&<div className="tip md5-empty"><b>没有找到其他匹配记录</b><p>已核对本机版本历史、已删除文件和其他来稿，排除了本条来稿。{docx?'超过 64 MiB 或内容过于复杂的 DOCX 只核对完整文件。':'此格式自动核对时仅查找完全相同的文件。'}{compareFamily(item.name)&&'可点「与工作稿比较」手动选择历史版本，查看具体差异。'}</p></div>}
      {others.map(h=>{
        const d:Doc=docs.find(x=>x.id===h.doc); if(!d)return null
        const same=h.kind==='exact',old=h.seq<d.count
        return <div className="matchbox" key={d.id}>
          <div className="spread"><Badge hit={h}/><small>{same?'SHA-256 一致':'内容相似度 '+Math.min(99.9,h.score*100).toFixed(1)+'%'}</small></div>
          <h3>{same?'与':'最接近'}《{slim(d.name)}》的 V{h.seq}{same?' 完全相同':''}</h3>
          {!d.path&&h.name&&<p className="match-name">对应文件　{h.name}</p>}
          <p>{h.summary}</p>
          {d.deletedAt!=null?<div className="warning"><Trash2/><span>原位置已找不到这份工作稿，仍可查看历史版本或另存副本。</span></div>:old&&<div className="warning"><TriangleAlert/><span>本机已保留到 V{d.count}，请先核对后续改动，避免覆盖工作稿。</span></div>}
          {old&&h.atLatest===d.latest&&<p className="subtle">与 V{d.count} 相比　{h.vsLatest}</p>}
          <div className="row wrap">
            {(!same||old)&&pairAllowed(originalName(d),item.name)&&<button className="primary" onClick={()=>act('compare',[vref(d.latest),ref])}><GitCompareArrows/>与 V{d.count} 比较</button>}
            {old&&!same&&pairAllowed(h.name||originalName(d),item.name)&&<button onClick={()=>act('compare',[vref(h.id),ref])}>与 V{h.seq} 比较</button>}
            <button onClick={()=>act('doc',d.id)}>查看历史<ChevronRight/></button>
          </div>
          {h.atLatest!==d.latest&&<p className="subtle">核对后工作稿有更新。可点“重新核对”刷新匹配结果。</p>}
        </div>
      })}
      <button onClick={()=>act('restore',ref)}><Copy/>另存来稿副本</button>
    </div>
  </div>
}

function Sources({data,act,pin,peekState,picker,aiSettings}){
  const monitoredFiles=new Set(data.docs.map((d:Doc)=>d.path))
  return <div className="settings">
    <div className="spread"><h2>监控位置</h2><button onClick={()=>act('rescan')}><RefreshCw/>立即检查</button></div>
    {picker}
    <p>只影响新添加的文件夹。添加单个文件或手动核对来稿时可选全部支持的类型。</p>
    {['work','inbox'].map(role=><section key={role}>
      <div className="spread"><h3>{role==='work'?'工作稿':'来稿文件夹'}</h3>
      <div className="row">{role==='work'&&<button onClick={()=>act('file')}><FilePlus2/>添加文件</button>}
      <button onClick={()=>act(role)}><FolderPlus/>添加文件夹</button></div></div>
      <p>{role==='work'?'记录文件夹及子目录中符合所选类型的文件，首次检查也会留存已有文件。首次检查后，新文件与其他工作稿的旧版完全一致、或 DOCX 内容高度相似时，会在来稿核对中提醒。':'只检查添加位置后新增或改动的文件。请选择专用收件目录，和工作稿分开存放。'}</p>
      {data.roots.filter(r=>r.role===role).map(r=><div className="source" key={r.path}><span className={'lamp '+(r.degraded?'scanning':r.state)}/><div><b>{r.path}</b><small className={r.state==='offline'||r.degraded?'warn':''}>{r.message}　·　{monitoredFiles.has(r.path)?extension(r.path).toUpperCase():formatLabel(r.formats)}</small></div><button className="minor" onClick={()=>act('stop',r)}>停止监控</button></div>)}
    </section>)}
    {data.problems.length>0&&<section><h3>未能留版的文件</h3>{data.problems.map((x,i)=><p key={i}>{x.name}　{x.error}</p>)}</section>}
    <section>
      <div className="spread"><h3>本机历史库　{space(data.bytes)}</h3><button className="minor" onClick={()=>act('folder')}>查看目录<FolderOpen/></button></div>
      <p className="path">{data.dir}</p><p>已收录 {data.docs.length} 份文档、{data.mail.length} 份来稿。版本按内容去重，保留完整文件，不自动清理。请留意本机可用空间，定期备份历史库。</p><p>自动核对会查找完全相同的文件，并提取 64 MiB 以内、结构可解析的 DOCX 文字来判断相似度。手动比对支持两份 Excel、两份 Word 或两份 PDF。</p>
      <AuditBox status={data.audit} run={cmd=>act(cmd)} open={item=>item.doc?act('hashTarget',item):act('mail',item.id)}/>
    </section>
    <section><div className="spread"><h3>AutoCAD 图纸版本提示</h3><button role="switch" aria-label="AutoCAD 图纸版本提示" aria-checked={!!peekState?.cadHints} disabled={!peekState?.supported} className={'switch '+(peekState?.cadHints?'on':'')} onClick={()=>act('cadToggle',!peekState?.cadHints)}><span/></button></div>
      <p>开启后，打开或切换 DWG、DXF 时在右下角短暂提示版本。稿迹在本机读取活动图纸的路径和保存状态，仅对已收录且仍在监控的图纸核对文件内容。不会自动添加监控。</p>
    </section>
    <section><div className="spread"><h3>WPS / Office 文档历史浮窗</h3><button role="switch" aria-label="打开已收录文档时显示悬浮入口" aria-checked={!!peekState?.autoBadge} className={'switch '+(peekState?.autoBadge?'on':'')} onClick={()=>act('peekToggleAuto',!peekState?.autoBadge)}><span/></button></div>
    <p>打开已收录的工作稿后，点右下角「存一版」保存当前文件并留下历史，右键保存后可写备注。只有确认当前文件可编辑时才显示保存按钮。点「历史」或按 {peekState?.shortcut||'Ctrl+Alt+H'} 可查看旧版{peekState&&!peekState.shortcutRegistered?'（快捷键可能被其他软件占用，仍可从浮标或托盘打开）':''}。</p>
    <div className="row"><button className="minor" onClick={()=>act('peekOpen')}><History/>打开历史浮窗</button></div></section>
    <section><div className="spread"><h3>登录 Windows 后自动运行</h3><button role="switch" aria-label="登录后自动运行" aria-checked={pin} className={'switch '+(pin?'on':'')} onClick={()=>act('togglePin',!pin)}><span/></button></div>
    <p>关闭主窗口后仍在托盘记录，约每 60 秒补查一次。电脑关机、应用退出、断网或短时间连续写入时，部分中间稿可能无法留存。需要长期保留的报送稿请单独归档。</p></section>
    {aiSettings}
    <div className="spread"><small>稿迹　{__APP_VERSION__}　·　内置 DocDiff 2.0.2 比对</small><button onClick={()=>act('quit')}><Power/>退出稿迹</button></div>
  </div>
}

function App(){
  const [data,setData]=useState<Model>(empty),[tab,setTab]=useState('docs'),[filter,setFilter]=useState('')
  const [filters,setFilters]=useState(defaults)
  const [docId,setDoc]=useState(0),[deletedId,setDeleted]=useState(0),[mailId,setMail]=useState(0),[versions,setVersions]=useState<Ver[]>([])
  const [modal,setModal]=useState<any>(null),[menu,setMenu]=useState(false),[pin,setPin]=useState(false),[peekState,setPeekState]=useState<PeekState|null>(null),[text,setText]=useState('')
  const [busy,setBusy]=useState(false),[toast,setToast]=useState<{msg:string,id?:number,error?:boolean,deleted?:boolean}|null>(null)
  const [drag,setDrag]=useState(false)
  const [formats,setFormats]=useState(allFormats)
  const [noteRefresh,setNoteRefresh]=useState(0)
  const [result,setResult]=useState<HashResult|null>(null),[looking,setLooking]=useState(false),[hashError,setHashError]=useState('')
  const [mailRefresh,setMailRefresh]=useState(0)
  const [aiState,setAIState]=useState<AIState|null>(null),[aiError,setAIError]=useState('')
  const [aiTarget,setAITarget]=useState<AITarget|null>(null)
  const [localTarget,setLocalTarget]=useState<CompareTarget|null>(null)
  const [target,setTarget]=useState<{doc:number,id:number}|null>(null)
  const inHash=tab==='md5'
  const picker=<FormatPicker formats={formats} onChange={setFormats}/>
  const expiry=useRef<any>(),dropCount=useRef(0),dispatch=useRef<any>()
  function flash(msg:string,id?:number,error=false,deleted=false){clearTimeout(expiry.current);setToast({msg,id,error,deleted});expiry.current=setTimeout(()=>setToast(null),error?9000:5200)}
  const reload=()=>ask('state').then(setData).catch(e=>flash(e.message,0,true))
  function loadAI(){
    setAIError('')
    ask('aiState').then(setAIState).catch(e=>setAIError(e.message))
  }
  const [activeDocs,deletedDocs]=useMemo(()=>{
    const active:Doc[]=[],deleted:Doc[]=[]
    for(const d of data.docs)(d.deletedAt==null?active:deleted).push(d)
    // 普通工作稿沿用后端按原文件修改时间降序排列的结果。
    deleted.sort((a,b)=>b.deletedAt! - a.deletedAt!)
    return [active,deleted]
  },[data.docs])
  const inDeleted=tab==='deleted'
  const typedDocs=useMemo(()=>filters.type?activeDocs.filter(d=>groupByExt.get(extension(originalName(d)))===filters.type):activeDocs,[activeDocs,filters.type])
  const {rows,hints}=useMemo(()=>{
    const words=tokens(filter),hints=new Map<number,Hint>()
    if(tab!=='docs'&&tab!=='deleted'){
      const rows=words.length?data.mail.filter(x=>{
        const text=(x.path+' '+x.name).normalize('NFKC').toLowerCase()
        return words.every(word=>text.includes(word))
      }):data.mail
      return {rows,hints}
    }
    const rows=(tab==='docs'?typedDocs:deletedDocs).filter(d=>{
      if(tab==='docs'&&!inScope(d,filters.scope))return false
      const result=matchDoc(d,words)
      if(result&&result!==true)hints.set(d.id,result)
      else if(result&&(filters.scope==='note'||filters.scope==='tag')){
        const note=d.historyHints?.find(h=>filters.scope==='tag'?h.labels?.length:h.note)
        if(note)hints.set(d.id,note)
      }
      return !!result
    })
    return {rows,hints}
  },[typedDocs,deletedDocs,data.mail,filter,filters.scope,tab])
  const filtered=!!filter||!!filters.type||filters.scope!=='all'
  const selectedDoc=inDeleted?deletedId:docId
  const doc=tab==='docs'||inDeleted?(rows.find(x=>x.id===selectedDoc)||rows[0]) as Doc|undefined:undefined
  const mail=tab==='mail'?(rows.find(x=>x.id===mailId)||rows[0]) as Mail|undefined:undefined
  const start=Math.floor(Math.max(0,rows.findIndex(x=>x.id===(doc||mail)?.id))/listPageSize)*listPageSize
  const choose=tab==='docs'?setDoc:inDeleted?setDeleted:setMail
  const selection=useRef<HTMLButtonElement>(null)
  const currentAI=aiState?.enabled&&aiTarget&&(aiTarget.type==='version'?doc?.id===aiTarget.doc:mail?.id===aiTarget.id)?aiTarget:null
  useEffect(()=>{if(aiTarget&&!currentAI)setAITarget(null)},[aiTarget,currentAI])
  useEffect(()=>{selection.current?.scrollIntoView({block:'nearest'})},[tab,doc?.id,mail?.id,start,filter,filters])
  const sortLabel=tab==='docs'?'修改时间':inDeleted?'发现时间':'接收时间'
  useEffect(()=>{
    reload()
    loadAI()
    ask('pin').then(setPin).catch(()=>{})
    ask('peekState').then(setPeekState).catch(()=>{})
    return bridge.listen(e=>{
      if(e.type==='reload'){reload();setNoteRefresh(n=>n+1)}
      if(e.type==='audit')setData(d=>({...d,audit:e.state}))
      if(e.type==='notice')flash(e.title+'　'+e.body,e.id)
      if(e.type==='missingNotice')flash(e.title+'　'+e.body,e.id,false,true)
      if(e.type==='deleted')dispatch.current('deleted',e.id)
      if(e.type==='doc')dispatch.current('doc',e.id)
      if(e.type==='settings')go('settings')
      if(e.type==='open')dispatch.current('mail',e.id)
      if(e.type==='pick')dispatch.current('incoming')
    })
  },[])
  useEffect(()=>{
    let ok=true
    if(doc)ask('versions',doc.id).then(v=>{if(ok)setVersions(v)}).catch(e=>flash(e.message,0,true))
    return ()=>{ok=false}
  },[doc?.id,doc?.latest,doc?.mtime,noteRefresh])
  useEffect(()=>{
    if(doc&&!selectedDoc)choose(doc.id)
    if(mail&&!mailId)setMail(mail.id)
  },[doc?.id,selectedDoc,choose,mail?.id,mailId])
  useEffect(()=>{
    const seen=()=>{if(mail&&!mail.seen&&document.hasFocus())ask('seen',mail.id).catch(()=>{})}
    seen(); window.addEventListener('focus',seen);return()=>window.removeEventListener('focus',seen)
  },[mail?.id,mail?.seen])
  useEffect(()=>{
    const fn=(e:KeyboardEvent)=>{
      if(document.querySelector('dialog[open]'))return
      if(e.key==='Escape'){setMenu(false);setModal(null);setToast(null)}
      if(e.ctrlKey&&e.key==='f'){document.querySelector<HTMLInputElement>('.find input,.md5-form input')?.focus();e.preventDefault()}
    }
    window.addEventListener('keydown',fn);return()=>window.removeEventListener('keydown',fn)
  },[])
  function clearFilters(){setTarget(null);setFilter('');setFilters(defaults)}
  function go(t:string){setLocalTarget(null);setAITarget(null);setTab(t);clearFilters();setMenu(false);setToast(null)}
  async function act(cmd:string,arg?:any){
    setMenu(false)
    if(cmd==='ai'){if(aiState?.enabled)setAITarget(arg);return}
    if(cmd==='hashTarget'){
      if(arg.type==='mail'){go('mail');setMail(arg.id);return}
      if(deletedDocs.some(d=>d.id===arg.doc)){go('deleted');setDeleted(arg.doc)}
      else {go('docs');setDoc(arg.doc)}
      setTarget({doc:arg.doc,id:arg.id})
      return
    }
    if(cmd==='deleted'||(cmd==='doc'&&deletedDocs.some(d=>d.id===arg))){
      go('deleted');setDeleted(arg)
      if(cmd==='deleted')await reload()
      return
    }
    if(cmd==='doc'){go('docs');setDoc(arg);return}
    if(cmd==='mail'){go('mail');setMail(arg);return}
    if(cmd==='note'){setText(arg.note);setModal({type:cmd,arg});return}
    if(cmd==='stop'){setModal({type:cmd,arg});return}
    if(busy)return
    if(cmd==='localCompare'||(cmd==='compare'&&!arg)){
      setLocalTarget(arg||{type:'files'})
      setToast(null)
      setDrag(false)
      dropCount.current=0
      return
    }
    if(cmd==='quick'){
      go('md5')
      setHashError('')
      try{
        if(arg.files){
          if(arg.files.length!==1)throw Error('MD5 快查一次只能拖入一个文件。')
          arg={path:arg.files[0]}
        }
        if('md5' in arg&&!/^[a-f0-9]{32}$/i.test(arg.md5))throw Error('请输入 32 位 MD5 值，只能使用数字和字母 A 到 F。')
        setLooking(true)
        setBusy(true)
        const found=await ask('hashLookup',arg)
        if(found)setResult(found)
      }catch(e:any){setHashError(e.message);setResult(null)}
      finally{setLooking(false);setBusy(false)}
      return
    }
    try{
      setBusy(true)
      if(cmd==='audit'||cmd==='cancelAudit'){
        const audit=await ask(cmd)
        setData(d=>({...d,audit}))
        return
      }
      if(cmd==='group'){
        const paths:string[]=await ask('selectGroup')
        if(!paths.length)return
        if(paths.length<2||paths.length>50)throw Error('请一次选择同一文档的 2 至 50 个版本')
        setText(slim(fileName(paths[0])));setModal({type:cmd,arg:paths});return
      }
      if(cmd==='approve'){
        if(modal.type==='note'){await ask('note',{id:modal.arg.id,label:text});setNoteRefresh(n=>n+1)}
        if(modal.type==='stop')await ask('remove',modal.arg.path)
        if(modal.type==='group'){
          const v=await ask('group',{paths:modal.arg,title:text})
          go('docs');setDoc(v.doc);flash('已收录 '+v.seq+' 个版本，原文件保持不变')
        }
        setModal(null)
      } else if(['file','work','inbox'].includes(cmd)){
        if(cmd!=='file'&&!formats.length)throw Error('请至少选择一种文件夹监控类型')
        const p=await ask('add',{kind:cmd,formats:cmd==='file'?allFormats:formats})
        if(!p)return
        if(cmd!=='file')setFormats(allFormats)
        if(cmd==='inbox')go('settings')
        else {go('docs');setDoc(0)}
        flash('已添加 '+fileName(p)+'，正在检查文件')
      } else if(cmd==='incoming'){
        const out=await ask('incoming',arg)
        if(!out.length)return
        const ids=out.filter(x=>x.id),bad=out.find(x=>x.error)
        if(ids.length){go('mail');setMail(ids.at(-1).id)}
        if(bad)flash('有 '+(out.length-ids.length)+' 份未处理。'+bad.error,0,true)
        else if(ids.length>1)flash('已核对 '+ids.length+' 份来稿')
      } else if(cmd==='togglePin')setPin(await ask(cmd,arg))
      else if(cmd==='peekToggleAuto'||cmd==='cadToggle')setPeekState(await ask(cmd,arg))
      else if(cmd==='peekOpen'){await ask(cmd);return}
      else {
        const result=await ask(cmd,arg)
        if(cmd==='copyMD5'){flash('已复制 MD5');return}
        if(cmd==='locate'){if(result)flash('已在文件资源管理器中定位　'+fileName(result));return}
        if(cmd==='tag'){setNoteRefresh(n=>n+1);flash((arg.add?'已标记「':'已移除「')+arg.label+'」')}
        if(cmd==='rollback'&&result){
          await reload()
          go('docs');setDoc(result.doc);setTarget({doc:result.doc,id:result.id})
          flash(result.warning||'已用 V'+result.from+' 恢复为 V'+result.seq+'，此前版本都在',0,!!result.warning)
          return
        }
        if(cmd==='joinMove'&&result){
          await reload()
          go('docs');setDoc(result.doc);setNoteRefresh(n=>n+1)
          flash('已接上历史，共 '+result.seq+' 版。磁盘上的文件没有改动。')
          return
        }
        if(cmd==='dismissMove')flash('已分开保留两份历史')
        if(cmd==='restoreOriginal'&&result){
          await reload()
          go('docs');setDoc(arg.doc);flash('已恢复到原位置　'+fileName(result))
          return
        }
        if(cmd==='restore'&&result)flash('已另存副本并校验文件内容')
        if(cmd==='recheck'){setMailRefresh(v=>v+1);flash('已用当前历史重新匹配')}
        if(cmd==='rescan')flash('已完成检查，连接状态见监控设置')
      }
      await reload()
    }catch(e:any){flash(e.message,0,true)}
    finally{setBusy(false)}
  }
  dispatch.current=act
  const degraded=data.roots.some(r=>r.degraded),offline=data.roots.some(r=>r.state==='offline')
  const active=data.roots.filter(x=>x.state==='ready').length,issue=degraded||offline||data.problems.length>0
  const count=data.mail.filter(x=>!x.seen).length
  const scanning=data.roots.some(x=>x.state==='scanning')
  const health=data.problems.length?'有文件未能留版':offline?'有位置离线':degraded?'通知中断 · 定时检查':scanning?'正在检查文件':!data.roots.length?'尚未添加监控':active+' / '+data.roots.length+' 处监控中'
  const home=tab==='docs'&&!data.docs.length&&!filter
  const options=[
    ['file','添加工作稿',FilePlus2],['work','监控工作文件夹',FolderPlus],['group','整理已有版本',Layers3],['inbox','监控来稿文件夹',Inbox]
  ] as const
  return <div className="shell" onDragOver={e=>{e.preventDefault();e.dataTransfer.dropEffect='copy'}}
    onDragEnter={e=>{e.preventDefault();if(localTarget||currentAI)return;dropCount.current++;if(e.dataTransfer.types.includes('Files')) setDrag(true)}}
    onDragLeave={()=>{if(--dropCount.current<=0){dropCount.current=0;setDrag(false)}}}
    onDrop={e=>{e.preventDefault();setDrag(false);dropCount.current=0;const files=bridge.paths(Array.from(e.dataTransfer.files));if(!modal&&!currentAI&&!localTarget&&files.length){if(inHash)act('quick',{files});else act('incoming',files)}}}>
    <div className="chrome"><img src="./trace.svg" alt=""/><b>稿迹</b><span>DocTrace</span></div>
    <div className="body"><aside>
      <div className="navlabel">文档空间</div>
      <button className={tab==='docs'?'sel':''} onClick={()=>go('docs')}><History/>版本历史<span>{activeDocs.length||''}</span></button>
      <button className={tab==='mail'?'sel':''} onClick={()=>go('mail')}><Inbox/>来稿核对{count>0&&<b>{count}</b>}</button>
      <button className={inHash?'sel':''} onClick={()=>go('md5')}><Hash/>MD5 快查</button>
      <button className={inDeleted?'sel':''} onClick={()=>go('deleted')}><Trash2/>已删除文件<span>{deletedDocs.length}</span></button>
      <button onClick={()=>act('compare')}><GitCompareArrows/>双稿比对<ArrowUpRight className="end"/></button>
      <div className="divider"/>
      <button className={tab==='settings'?'sel':''} onClick={()=>go('settings')}><MonitorCog/>监控设置{issue&&<TriangleAlert className="end warn"/>}</button>
      <div className="spacer"/>
      <button className="local" onClick={()=>go('settings')}><span className={'lamp '+(issue?'offline':scanning?'scanning':active?'ready':'')}/><span>{health}</span><ChevronRight/></button>
      <button className="storage" onClick={()=>{go('settings');requestAnimationFrame(()=>document.querySelector('.vault-audit')?.scrollIntoView({block:'center'}))}}>
        <HardDrive/>{data.audit?.phase==='running'?'校验中':data.audit?.errors||data.audit?.phase==='failed'?'历史库待复核':'本机历史库'} <b>{space(data.bytes)}</b></button>
    </aside>
    <main>
      <div className="toolbar">
        <h2>{tab==='docs'?'版本历史':tab==='mail'?'来稿核对':inDeleted?'已删除文件':inHash?'MD5 快查':'监控设置'}</h2>
        <div className="spacer"/>
        {busy&&<LoaderCircle className="spin"/>}
        {tab!=='settings'&&!inHash&&!home&&<label className="find"><Search/><input aria-label="搜索" placeholder={tab==='mail'?'搜索文件名或路径':'文件、路径、标记或备注'} title="多个关键词用空格分隔 · Ctrl+F" value={filter} onChange={e=>{setTarget(null);setFilter(e.target.value)}}/>{filter&&<button aria-label="清除搜索" onClick={()=>setFilter('')}><X/></button>}</label>}
        {tab!=='settings'&&!inHash&&<button onClick={()=>act('incoming')}><Inbox/>检查来稿</button>}
        <div className="relative"><button className="primary" onClick={()=>setMenu(!menu)}><Plus/>添加<ChevronDown/></button>
        {menu&&<><div className="back" onClick={()=>setMenu(false)}/><div className="menu">{picker}{options.map(([k,label,I])=><button key={k} onClick={()=>act(k)}><I/>{label}</button>)}</div></>}</div>
      </div>
      {inHash?<HashPage key={result?.sha||'text'} data={data} result={result} looking={looking} error={hashError} act={act}/>:tab==='settings'?<Sources data={data} act={act} pin={pin} peekState={peekState} picker={picker} aiSettings={<AISettings state={aiState} ask={ask} onChange={setAIState} loadError={aiError} onRetry={loadAI}/>}/>:home?<Home act={act} picker={picker}/>:!rows.length?<div className="blank">
        {filtered?<><Search/><h2>没有找到相关文件</h2>
          {tab==='docs'&&<FiltersBar formats={categories} docs={typedDocs} filters={filters} setFilters={setFilters}/>}
          <button onClick={clearFilters}>清除搜索和筛选</button></>:inDeleted?<>
          <Trash2/><h2>暂无已删除文件</h2>
          <p>监控中发现原文件缺失时，这里会保留全部历史版本。移动或改名也可能被记录为删除。</p>
        </>:tab==='docs'?<>
          <History/><h2>当前工作稿都已离开原位置</h2>
          <p>已保留所有历史版本，可查看需要的版本并另存或恢复。</p>
          <button className="primary" onClick={()=>go('deleted')}>查看已删除文件（{deletedDocs.length}）<ChevronRight/></button>
        </>:<>
          <MailCheck/><h2>把同事发来的文件拖到这里</h2>
          <p>所有支持的格式均可核对是否与旧稿完全相同。DOCX 还可查找文字相似的版本。</p>
          {picker}
          <div className="row"><button className="primary" onClick={()=>act('incoming')}>选择来稿</button><button onClick={()=>act('inbox')}>监控来稿文件夹</button></div>
        </>}
      </div>:<div className="split">
        <section className="list" key={tab}>
          <div className="list-controls">
          {tab==='docs'&&<FiltersBar formats={categories} docs={typedDocs} filters={filters} setFilters={f=>{setTarget(null);setFilters(f)}}/>}
          <div className="rowcaption">
            <div className="file-summary">{rows.length} 份{doc?'文档':'来稿'}<span className="sort-order"><ArrowDownWideNarrow/>{sortLabel} · 最新在前</span></div>
            {rows.length>listPageSize&&<span className="pages">
              <button aria-label="上一页" disabled={!start} onClick={()=>choose(rows[start-listPageSize].id)}><ChevronLeft/></button>
              {1+start/listPageSize} / {Math.ceil(rows.length/listPageSize)}
              <button aria-label="下一页" disabled={start+listPageSize>=rows.length} onClick={()=>choose(rows[start+listPageSize].id)}><ChevronRight/></button>
            </span>}
          </div>
          </div>
          {rows.slice(start,start+listPageSize).map(x=><button className={'listitem '+(x.id===(doc||mail)?.id?'on':'')} key={x.id} ref={x.id===(doc||mail)?.id?selection:null} onClick={()=>choose(x.id)} title={x.path||originalName(x)}>
            <FileIcon name={originalName(x)}/><div><strong>{x.name}</strong>
              <div className="file-meta">{'count' in x?<small>{x.count} 个版本</small>:!x.hits.length&&(x.exactMailCount>0||x.lastReceived!=null)?<span className="badge text">曾收过</span>:<Badge hit={x.hits[0]}/>}
                <time title={sortLabel}>{when('count' in x?x.deletedAt??x.mtime:x.saved,true)}</time>
              </div>
              {'seen' in x&&!x.seen&&<em/>}
              {'count' in x&&!!x.possibleMoves?.length&&<small className="history-hint">可能改过名 · 待核对</small>}
              {hints.has(x.id)&&<small className="history-hint">V{hints.get(x.id)!.seq}　{[...(hints.get(x.id)!.labels||[]),hints.get(x.id)!.note].filter(Boolean).join(' · ')||hints.get(x.id)!.name}</small>}
            </div></button>)}
        </section>
        {doc&&<Versions key={'d'+doc.id+'-'+(hints.get(doc.id)?.id||0)} doc={doc} target={target?.doc===doc.id?target.id:hints.get(doc.id)?.id} versions={versions[0]?.doc===doc.id?versions:[]} act={act} busy={busy} aiEnabled={aiState?.enabled}
          others={doc.sameGroup?activeDocs.filter(d=>d.sameGroup===doc.sameGroup&&d.id!==doc.id):[]}/>}
        {mail&&<Letter key={'m'+mail.id} item={mail} docs={data.docs} act={act} revision={[mailRefresh,data.docs.length,data.mail.length,data.hashIndex?.total].join('-')} aiEnabled={aiState?.enabled}/>}
      </div>}
      <footer><span><ShieldCheck/>{aiState?.enabled?'本地历史 · AI 按需调用':'本地处理'}</span><i/>{inHash?'拖入单个文件快速核对，不会添加到历史库':'拖入 Word、Excel、PDF、PPT 或 CAD 文件核对来稿'}<div className="spacer"/>关闭窗口后在托盘运行</footer>
    </main>
    </div>
    {currentAI&&aiState&&<AIDialog key={currentAI.type+currentAI.id} target={currentAI} state={aiState} docs={data.docs} ask={ask} onDismiss={()=>setAITarget(null)}
      onSaved={()=>{setAITarget(null);setNoteRefresh(n=>n+1);void reload();flash('已保存版本备注')}}/>}
    {localTarget&&<LocalCompare target={localTarget} docs={data.docs} ask={ask} paths={bridge.paths} compareFamily={compareFamily} when={when} onDismiss={()=>setLocalTarget(null)}/>}
    {modal&&<div className="veil"><form onSubmit={e=>{e.preventDefault();act('approve')}}><h2>{modal.type==='note'?(drawing(modal.arg.name)?'V'+modal.arg.seq+' 版本备注':'版本备注'):modal.type==='stop'?'停止监控这个位置？':'整理为同一份文档'}</h2>
      {modal.type==='group'&&<><p>以下 {modal.arg.length} 份稿件按修改时间从早到晚编号。相邻的完全重复文件只记录一次，日期不代表正式状态。</p><div className="chosen">{modal.arg.map(p=><div title={p} key={p}>{fileName(p)}</div>)}</div></>}
      {modal.type!=='stop'?<input value={text} autoFocus maxLength={80} placeholder={modal.type==='note'?'例如  已发监理，等待回复':'这组文档的名称'} onChange={e=>setText(e.target.value)}/>:<><p>{modal.arg.path}</p><p>已保存的版本会保留。停止后这个位置的新修改不再记录。</p></>}
      <div className="row"><button type="button" onClick={()=>setModal(null)}>取消</button><button className="primary" disabled={busy}>{modal.type==='stop'?'停止监控':modal.type==='group'?'确认整理':'保存'}</button></div>
    </form></div>}
    {toast&&<div className={'toast '+(toast.error?'err':'')}><button onClick={()=>{if(toast.id)act(toast.deleted?'deleted':'mail',toast.id);setToast(null)}}>{toast.msg}{!!toast.id&&<ChevronRight/>}</button><button aria-label="关闭提示" onClick={()=>setToast(null)}><X/></button></div>}
    {drag&&<div className="drag"><Inbox/>{inHash?'松开一个文件，只查 MD5，不留存':'松开文件，核对来稿'}</div>}
  </div>
}
createRoot(document.getElementById('root')!).render(<App/>)
