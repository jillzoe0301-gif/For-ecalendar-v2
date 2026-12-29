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
 const editable=first<=data.due&&row.status==='未完成'&&!row.is_completed
 host.innerHTML='<strong style="font-size:16px">'+escape(row.title)+'</strong><p style="white-space:pre-line">'+escape(row.content||'')+'</p>'+
 '<table style="width:100%;font-size:14px;text-align:left;line-height:1.9"><thead><tr><th>服務名單</th><th>翻譯</th><th>期次</th><th>應服務日</th></tr></thead><tbody>'+
 data.people.map(x=>'<tr><td>'+escape(x.name)+'</td><td>'+escape(x.staff)+'</td><td>第'+Number(x.slot)+'次'+(x.visit?' · 親訪':'')+'</td><td>'+escape(x.due.slice(5))+'</td></tr>').join('')+'</tbody></table>'+
 (editable?'<form style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:12px"><label>預約日期 <input type="date" name="day" required></label><label>時間 <input type="time" name="clock" required></label><button class="primary-btn" type="submit">確認時間並同步評鑑</button></form><small role="status"></small>':first>data.due?'<p>已過共同期限，請由主管確認。</p>':'')
 if(!editable)return
 const form=host.querySelector('form'),day=form.elements.day,time=form.elements.clock,btn=form.querySelector('button')
 day.min=first;day.max=data.due
 if(data.time){day.value=data.date;time.value=data.time}
 form.onsubmit=async event=>{
  event.preventDefault()
  if(btn.disabled)return
  btn.disabled=true
  const {error}=await db.rpc('visit_appointment',{sid_in:row.schedule_id,at_day:day.value,at_time:time.value,expected_stamp:data.stamp})
  if(error){host.querySelector('small').textContent='未儲存，請核對日期或重新開啟確認行程是否已異動。';btn.disabled=false;return}
  modal.remove()
  await refresh()
 }
}
