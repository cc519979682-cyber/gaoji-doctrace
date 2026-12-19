import './version-menu.css'

type MenuOptions = {
  event: {clientX:number,clientY:number,currentTarget:EventTarget|null}
  version: {id:number,seq:number,doc:number,labels?:string[]}
  tag: (label:string,add:boolean)=>void
  restore?: ()=>void
  copy: ()=>void
  compare?: ()=>void
  note?: ()=>void
  current:boolean
  tagsOnly?:boolean
}

const presets=['已发老板','已发监理','已发甲方','双方确认','最终定稿']
const make=<K extends keyof HTMLElementTagNameMap>(tag:K,cls='',text='')=>{
  const node=document.createElement(tag)
  node.className=cls
  node.textContent=text
  return node
}
export function closeVersionMenu() {
  document.querySelector<HTMLDialogElement>('dialog.version-menu[open]')?.close()
}

export function versionMenu({event,version:v,tag,restore,copy,compare,note,current,tagsOnly}:MenuOptions) {
  closeVersionMenu()
  const box=make('dialog','version-menu')
  box.dataset.version=String(v.id)
  box.dataset.doc=String(v.doc)
  box.setAttribute('aria-label','V'+v.seq+' 版本操作')
  const anchor=(event.currentTarget as HTMLElement)?.getBoundingClientRect()
  const x=event.clientX||anchor?.left||25, y=event.clientY||anchor?.bottom||25
  function fit() {
    box.style.left=Math.max(22,Math.min(x-5,window.innerWidth-box.offsetWidth-22))+'px'
    box.style.top=Math.max(22,Math.min(y-10,window.innerHeight-box.offsetHeight-22))+'px'
  }
  function action(title:string,run:()=>void,cls='',close=true) {
    const btn=make('button',cls,title)
    btn.type='button'
    btn.setAttribute('aria-label',title)
    btn.onclick=()=>{if(close)box.close();run()}
    return btn
  }
  function heading(title:string) {
    const head=make('div','vm-head')
    head.append(make('strong','','V'+v.seq),make('span','',title))
    const close=action('×',()=>{},'vm-close')
    close.setAttribute('aria-label','关闭版本菜单')
    head.append(close)
    return head
  }
  function tags() {
    box.classList.add('vm-edit')
    const choices=make('div','vm-choices')
    for(const label of new Set([...presets,...(v.labels||[])])){
      const selected=!!v.labels?.includes(label)
      const btn=action(label,()=>tag(label,!selected))
      btn.setAttribute('aria-pressed',String(selected))
      btn.title=(selected?'移除标记「':'添加标记「')+label+'」'
      choices.append(btn)
    }
    const form=make('form','vm-custom')
    const input=make('input')
    input.placeholder='自定义标记'
    input.maxLength=30
    input.required=true
    input.setAttribute('aria-label','自定义标记')
    const save=make('button','','添加')
    save.type='submit'
    save.disabled=true
    input.oninput=()=>{save.disabled=!input.value.trim()}
    form.onsubmit=e=>{
      e.preventDefault()
      const label=input.value.trim()
      if(!label)return
      box.close()
      tag(label,true)
    }
    form.append(input,save)
    box.replaceChildren(heading('标记版本'),choices,form,make('div','vm-note','可加多个标记，再点已选项即可移除'))
    fit()
    choices.querySelector('button')?.focus({preventScroll:true})
  }
  box.addEventListener('close',()=>box.remove(),{once:true})
  box.addEventListener('click',e=>{
    if(e.target!==box)return
    const r=box.getBoundingClientRect()
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)box.close()
  })
  box.addEventListener('contextmenu',e=>e.preventDefault())
  box.addEventListener('keydown',e=>{
    e.stopPropagation()
    if(!['ArrowUp','ArrowDown'].includes(e.key)||e.target instanceof HTMLInputElement)return
    const list=Array.from(box.querySelectorAll<HTMLButtonElement>('button:enabled'))
    if(!list.length)return
    e.preventDefault()
    const i=list.indexOf(document.activeElement as HTMLButtonElement)
    list[(i+(e.key==='ArrowDown'?1:-1)+list.length)%list.length].focus()
  })
  document.body.append(box)
  const mark=action('标记版本',tags,'vm-action vm-mark',false)
  box.append(heading(current?'最近留存':'版本操作'),mark)
  if(note)box.append(action('写备注',note,'vm-action vm-note-edit'))
  if(restore)box.append(action('恢复到这一版',restore,'vm-action vm-restore'))
  box.append(make('hr'),action('另存副本',copy,'vm-action vm-copy'))
  if(compare)box.append(action('对比差异',compare,'vm-action'))
  box.showModal()
  if(tagsOnly)tags()
  else {fit();mark.focus({preventScroll:true})}
}
