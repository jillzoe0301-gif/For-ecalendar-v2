// The calendar is the authority for active staff. Never infer a reassignment from a name alone.
let stop=()=>{}
export function watchTransfers(db,profile,escape,refresh){
 stop()
 if(!['主管','管理員'].includes(profile?.role))return
 const panel=document.querySelector('#app .content-card')
 if(!panel)return
 const banner=document.createElement('div')
 banner.hidden=true
 panel.prepend(banner)
 let revision='',busy=false,disposed=false,dialog
 async function sync(){
  if(disposed||busy||document.hidden||!banner.isConnected||dialog?.open)return
  busy=true
  const {data,error}=await db.rpc('visit_transfer_alerts')
  busy=false
  if(disposed||!banner.isConnected)return
  if(error||!data){
   banner.hidden=false
   banner.textContent='定期服務轉派提醒暫時無法更新，請重新整理。'
   revision=''
   return
  }
  const groups=new Map()
  for(const x of data.rows){
   if(!groups.has(x.sid))groups.set(x.sid,[])
   groups.get(x.sid).push(x)
  }
  panel.querySelectorAll('[data-transfer-tag]').forEach(el=>el.remove())
  panel.querySelectorAll('[data-view-schedule]').forEach(card=>{
   if(!groups.has(card.dataset.viewSchedule))return
   const tag=document.createElement('span')
   tag.dataset.transferTag='1'
   tag.style.cssText='display:inline-block;padding:2px 6px;background:#A53324;color:white;font-weight:bold;border-radius:5px;font-size:12px'
   tag.textContent='待轉派'
   card.prepend(tag)
  })
  const fingerprint=JSON.stringify(data)
  if(fingerprint===revision)return
  revision=fingerprint
  banner.hidden=!groups.size
  if(!groups.size){banner.replaceChildren();return}
  banner.style.cssText='margin:6px 0;padding:9px 12px;border:1px solid #f4b28e;background:#fff1e6;color:#993716;border-radius:10px;flex-shrink:0'
  banner.innerHTML='<button type="button" style="color:inherit;font-weight:bold;background:none;border:0;text-align:left;width:100%;cursor:pointer">⚠ 定期服務待轉派 '+groups.size+' 筆行程 · '+data.rows.length+' 個期次　查看並轉派 ›</button>'
  banner.querySelector('button').onclick=()=>{
   dialog=document.createElement('dialog')
   dialog.style.cssText='width:min(680px,94vw);max-height:85dvh;padding:18px;border:1px solid #ddd;border-radius:14px;color:#253554;overflow:auto'
   dialog.innerHTML='<div style="display:flex;align-items:center;justify-content:space-between"><strong>定期服務待轉派</strong><button type="button" class="secondary-btn">關閉</button></div><p>只更換已選取人員的翻譯，保留原行程、主管及預約時間。</p>'
   dialog.querySelector('button').onclick=()=>dialog.close()
   for(const [sid,rows] of groups){
    const x=rows[0],section=document.createElement('section')
    section.style.cssText='padding:14px 0;border-top:1px solid #e1e5ef'
    section.innerHTML='<b>'+escape(x.title)+'</b>　'+escape(x.date)+' '+escape(x.time||'待約')+
     rows.map(y=>'<label style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between;margin:10px 0"><span>'+escape(y.worker)+' · 第 '+y.slot+' 次 · '+escape(y.old)+'<br><small style="color:#a33620">'+escape(y.reason)+'</small></span><select style="padding:8px;max-width:100%;width:auto"><option value="">選擇接手翻譯</option>'+
     data.choices.filter(o=>o.id!==y.original).map(o=>'<option value="'+escape(o.id)+'">'+escape(o.name)+' · '+escape(o.dept)+(o.name===y.next?'（名單指定）':'')+'</option>').join('')+'</select></label>').join('')+
     '<button type="button" class="primary-btn">確認轉派</button> <span role="status"></span>'
    const button=section.querySelector('button'),msg=section.querySelector('[role=status]')
    button.onclick=async()=>{
     const inputs=[...section.querySelectorAll('select')]
     const moves=rows.map((r,i)=>({...r,to:inputs[i].value})).filter(r=>r.to)
     if(!moves.length){msg.textContent='請先選擇接手翻譯。';return}
     if(!confirm(x.title+'\n'+moves.map(r=>r.worker+'：'+r.old+' → '+data.choices.find(o=>o.id===r.to).name).join('\n')+'\n確認轉派並保留原時間？'))return
     button.disabled=true
     const result=await db.rpc('visit_transfer',{sid_in:sid,moves})
     if(result.error){msg.textContent='轉派未確認，請關閉後重新核對行程與人員。';revision='';return}
     dialog.close()
     await refresh()
    }
    dialog.append(section)
   }
   dialog.onclose=()=>{dialog.remove();void sync()}
   document.body.append(dialog)
   dialog.showModal()
  }
 }
 const timer=setInterval(sync,60000)
 const initial=setTimeout(sync,180)
 window.addEventListener('focus',sync)
 document.addEventListener('visibilitychange',sync)
 stop=()=>{disposed=true;clearInterval(timer);clearTimeout(initial);window.removeEventListener('focus',sync);document.removeEventListener('visibilitychange',sync);dialog?.remove();banner.remove()}
}
