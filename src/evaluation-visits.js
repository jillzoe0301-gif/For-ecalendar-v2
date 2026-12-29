export const linkedVisit=row=>row?.description==='評鑑定期服務' && /^\((待約|已確認)\)/.test(row.title||'')
export function visitStyle(row){
 const [base,accent,ink]=row.start_time?['#E2EDFF','#396BD3','#204896']:['#FFEDC7','#F28418','#9E4000']
 return 'background:'+base+'!important;border:2px solid '+accent+'!important;border-left-width:5px!important;color:'+ink+';--schedule-card-surface:'+base+';--schedule-accent:'+accent+';--schedule-tag-bg:'+base+';--schedule-tag-text:'+ink+';'
}
export async function mountVisit(modal,row,db,escape,today,refresh){
 const host=document.createElement('div')
 host.style.cssText='display:block;padding:14px;border-radius:12px;background:#f3f5fb;color:#263652;margin:8px 0;max-width:100%;overflow:auto'
 modal.querySelector('.schedule-view-modal-content').prepend(host)
 host.textContent='讀取定期服務名單…'
 const {data,error}=await db.rpc('visit_appointment',{sid_in:row.schedule_id})
 if(error||!data){host.textContent='僅指派人員、建立者及管理員可查閱名單。';return}
 const first=data.from>today?data.from:today
 const daysOff=new Set(data.offDays||[])
 function earlier(value){
  if(!value)return ''
  const d=new Date(value+'T12:00:00Z')
  while([0,6].includes(d.getUTCDay())||daysOff.has(d.toISOString().slice(0,10)))d.setUTCDate(d.getUTCDate()-1)
  return d.toISOString().slice(0,10)
 }
 const last=earlier(data.due)
 const editable=first<=last&&row.status==='未完成'&&!row.is_completed
 host.innerHTML='<strong style="font-size:16px">'+escape(row.title)+'</strong><p style="white-space:pre-line">'+escape(row.content||'')+'</p>'+
 '<table style="width:100%;font-size:14px;text-align:left;line-height:1.9"><thead><tr><th>服務名單</th><th>翻譯</th><th>期次</th><th>應服務日</th></tr></thead><tbody>'+
 data.people.map(x=>'<tr><td>'+escape(x.name)+'</td><td>'+escape(x.staff)+'</td><td>第'+Number(x.slot)+'次'+(x.visit?' · 親訪':'')+'</td><td>'+escape(x.due.slice(5))+'</td></tr>').join('')+'</tbody></table>'+
 (editable?'<form style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;margin:14px 0 0;padding:0"><label>預約日期 <input type="date" name="day" required></label><label>時間 <input type="time" name="clock" required></label><button class="primary-btn" type="submit">確認時間並同步評鑑</button></form><small role="status" style="display:block;margin-top:7px;color:#8a4604">遇週末、台灣國定假日或補假，自動提前至前一工作日。</small>':first>last?'<p>共同期間內已無可約工作日，請由主管確認。</p>':'')
 if(!editable)return
 const form=host.querySelector('form'),day=form.elements.day,time=form.elements.clock,btn=form.querySelector('button')
 const msg=host.querySelector('small')
 for(const field of [day,time]){
  field.parentElement.style.cssText='display:grid;grid-template-columns:minmax(0,1fr);gap:5px;margin:0;padding:0;line-height:20px;min-width:0;flex:1 1 115px'
 }
 btn.style.cssText='flex:1 0 auto;justify-content:center;align-items:center;display:flex;padding:0 13px;white-space:nowrap'
 for(const el of [day,time,btn]){
  for(const prop of ['height','min-height','max-height'])el.style.setProperty(prop,'40px','important')
  el.style.setProperty('margin','0','important')
  el.style.setProperty('box-sizing','border-box','important')
  el.style.setProperty('align-self','end','important')
  if(el!==btn)el.style.cssText+=';min-width:0;width:100%;padding:0 8px'
 }
 day.min=first;day.max=data.due
 function adjust(){
  const selected=day.value
  if(!selected)return false
  const before=earlier(selected)
  if(before<first||before>last||selected>data.due){
   day.value=''
   msg.textContent='提前後超出共同可約期間或早於今天，請重新選擇工作日。'
   return false
  }
  if(selected!==before){
   day.value=before
   msg.textContent=selected+' 為假日，已提前至 '+before+'，時間不變。'
  }else msg.textContent='預約日 '+before+'，確認後會同步至評鑑。'
  return true
 }
 day.onchange=adjust

 if(data.time){day.value=data.date;time.value=data.time}
 form.onsubmit=async event=>{
  event.preventDefault()
  if(btn.disabled||!adjust())return
  btn.disabled=true
  const {error}=await db.rpc('visit_appointment',{sid_in:row.schedule_id,at_day:day.value,at_time:time.value,expected_stamp:data.stamp})
  if(error){host.querySelector('small').textContent='未儲存，請核對日期或重新開啟確認行程是否已異動。';btn.disabled=false;return}
  modal.remove()
  await refresh()
 }
}
