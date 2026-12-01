// Desktop-only presentation. Original inputs remain the source of truth.
const desktop = () => matchMedia('(min-width:769px) and (pointer:fine)').matches
const el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls; if (text != null) n.textContent = text; return n }
const button = (text, cls='dc-button') => {const n=el('button',cls,text); n.type='button'; return n}
const change = input => input.dispatchEvent(new Event('change',{bubbles:true}))
const name = input => {
  const label = input.closest('label')
  const copy = (label?.querySelector('span') || label)?.cloneNode(true)
  copy?.querySelectorAll('small,input').forEach(n=>n.remove())
  return (copy?.textContent || input.value).split('｜')[0].trim()
}
const department = input => {
  const label=input.closest('label')
  return label?.dataset.choiceDepartment || label?.querySelector('small')?.textContent.trim() || (label?.querySelector('span')?.textContent||'').split('｜')[1]?.trim() || ''
}
// Presentation-only categories; managed location records and addresses are not changed.
const locationGroup = text => {
  if(/移民署|移民服務站/.test(text))return '移民署'
  if(/就業|職訓|勞動力發展署/.test(text))return '就業中心'
  if(/勞動部|勞保局|勞工局|勞動局|勞工處|勞政/.test(text))return '勞政機關'
  if(/辦事處|代表處|印辦|菲辦|越辦|泰辦|越南換護照|印尼換護照|菲律賓換護照|泰國換護照/.test(text))return '駐台辦事處'
  return '其他地點'
}
const locationGroups = ['', '駐台辦事處', '移民署', '就業中心', '勞政機關', '其他地點']
let activeClose
function popup(anchor, host, title, build, compact=false) {
  activeClose?.()
  const panel=el('section',compact?'dc-popup dc-people-popup':'dc-popup')
  panel.setAttribute('role','dialog'); panel.setAttribute('aria-label',title)
  const head=el('div','dc-popup-head'), close=button('×')
  head.append(el('strong','',title),close); panel.append(head); host.append(panel)
  anchor.setAttribute('aria-expanded','true')
  const dismiss=()=>{panel.remove();anchor.setAttribute('aria-expanded','false');document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',key,true);window.removeEventListener('resize',dismiss);if(activeClose===dismiss)activeClose=null}
  const outside=e=>{if(!panel.contains(e.target)&&!anchor.contains(e.target))dismiss()}
  const key=e=>{if(e.key==='Escape'){e.stopPropagation();dismiss();anchor.focus()}}
  close.onclick=dismiss; activeClose=dismiss
  document.addEventListener('pointerdown',outside,true);document.addEventListener('keydown',key,true);window.addEventListener('resize',dismiss)
  build(panel,dismiss)
  const r=anchor.getBoundingClientRect(), width=Math.min(Math.max(r.width,compact?270:300),compact?320:420,window.innerWidth-24)
  panel.style.width=width+'px';panel.style.left=Math.max(12,Math.min(r.left,window.innerWidth-width-12))+'px'
  const h=panel.getBoundingClientRect().height
  panel.style.top=Math.max(12,Math.min(r.bottom+6,window.innerHeight-h-12))+'px'
  panel.querySelector('input[type=search]')?.focus({preventScroll:true})
}
function search(panel, placeholder, onChange){
  const input=el('input','dc-search');input.type='search';input.placeholder=placeholder;input.setAttribute('aria-label',placeholder);input.autocomplete='off';input.onkeydown=e=>{if(e.key==='Enter')e.preventDefault()};input.oninput=()=>onChange(input.value.trim().toLowerCase());panel.append(input)
}
function multi(anchor,host,source,title,{overview=false,group=false,extra=false,staffDepartment=()=>'',searchText='',scrollTop=0,focusedValue}={}){
  const all=[...source.querySelectorAll('input[type=checkbox]')]
  const selected=new Set(all.filter(i=>i.checked));let query=searchText.trim().toLowerCase()
  popup(anchor,host,title,(panel,dismiss)=>{
    const list=el('div','dc-options dc-multi-options'),foot=el('div','dc-popup-actions dc-multi-footer')
    if(extra) list.classList.add('dc-options-grid')
    const allBtn=button('全選','dc-button dc-text-action'),clear=button('清除','dc-button dc-text-action'),count=el('span','dc-count'),apply=button('套用','dc-button dc-primary')
    const departments=new Map()
    for(const i of all){const d=department(i)||(group?staffDepartment(i.value):'');if(d)departments.set(i.value,d)}
    if(group)for(const i of host.querySelectorAll('input[type=checkbox]')){const d=department(i);if(d&&!departments.has(i.value))departments.set(i.value,d)}
    const visible=()=>all.filter(i=>name(i).toLowerCase().includes(query))
    const byDepartment=rows=>{if(!group)return rows;const groups=new Map();for(const i of rows){const d=departments.get(i.value)||'其他人員';if(!groups.has(d))groups.set(d,[]);groups.get(d).push(i)}return [...groups.values()].flat()}
    const draw=()=>{
      list.replaceChildren();let previous=null
      for(const input of byDepartment(visible())){
        const dept=group?(departments.get(input.value)||'其他人員'):''
        if(dept&&dept!==previous){list.append(el('div','dc-option-heading',dept));previous=dept}
        const row=button(name(input),'dc-option');row.setAttribute('aria-pressed',String(selected.has(input)));row.disabled=input.disabled
        row.dataset.optionValue=input.value
        row.onclick=()=>{selected.has(input)?selected.delete(input):selected.add(input);selectionChanged(input.value)}
        list.append(row)
      }
      if(!list.children.length)list.append(el('p','dc-count','沒有符合的選項'))
      count.textContent=selected.size+(extra||title.includes('部門')?' 項':' 位')
    }
    search(panel,extra?'搜尋附加行程':title.includes('部門')?'搜尋部門':'搜尋姓名',v=>{query=v;draw()})
    allBtn.onclick=()=>{visible().filter(i=>!i.disabled).forEach(i=>selected.add(i));selectionChanged()}
    clear.onclick=()=>{all.filter(i=>!i.disabled).forEach(i=>selected.delete(i));selectionChanged()}
    foot.append(allBtn,clear,count)
    if(!overview)foot.append(apply)
    panel.append(list,foot)
    const searchInput=panel.querySelector('input[type=search]')
    searchInput.value=searchText
    draw()
    list.scrollTop=scrollTop
    function selectionChanged(value){
      if(!overview){draw();return}
      for(const input of all)if(!input.disabled)input.checked=selected.has(input)
      const panelName=source.dataset.overviewFilterPanel
      const restore={overview,group,searchText:searchInput.value,scrollTop:list.scrollTop,focusedValue:value}
      dismiss()
      host.dataset.desktopFilterApply='1'
      host.requestSubmit()
      const form=document.getElementById(host.id)
      const details=form?.querySelector(`[data-overview-filter-panel="${panelName}"]`)
      if(details && desktop())multi(details.querySelector('summary'),form,details,title,restore)
    }
    if(overview && focusedValue!==undefined)queueMicrotask(()=>{
      list.querySelector(`[data-option-value="${CSS.escape(focusedValue)}"]`)?.focus({preventScroll:true})
    })
    apply.onclick=()=>{
      for(const i of all)if(!i.disabled&&i.checked!==selected.has(i)){i.checked=selected.has(i);change(i)}
      dismiss()
    }
  },group)
}
export function enhanceServiceEditor(form, mobile = false) {
  const field = name => form.elements.namedItem(name)
  const groupNodes = {
    timing: [field('time_type')?.closest('label'), form.querySelector('#editTimeRangeBlock, #timeRangeBlock')],
    settings: [...form.querySelectorAll('.edit-status-field, .schedule-status-field, .edit-note-field, :is(#editServiceBlock,.service-top-grid) > label:not(:has([name=schedule_type])), .extra-schedule-box, .service-record-box, .service-general-address-field, .vehicle-doc-row, :is(.edit-schedule-mode-box,.schedule-date-cycle-group) .inner-grid > :not(:has([name=start_date]))')],
    followup: [form.querySelector('.medical-followup-inline-box')],
    notify: [form.querySelector('.pa-notification-group')]
  }
  const controls = {}
  for (const [key, title] of Object.entries({timing:'時間', settings:mobile ? '行程設定' : '行程模式、附加行程與服務設定', followup:'下次回診', notify:'通知對象'})) {
    const nodes = groupNodes[key].filter(Boolean)
    nodes.forEach((node, index) => {
      if (!node.id) node.id = 'service-edit-' + key + '-' + index
      node.dataset.editGroup = key
    })
    if (mobile && (key === 'settings' || key === 'notify')) {
      const heading = el('h4', 'service-section-title edit-' + key, title)
      form.querySelector('.modal-actions').before(heading)
      continue
    }
    const trigger = button('', 'edit-disclosure edit-' + key)
    const summary = el('span', 'edit-summary')
    trigger.append(el('strong', '', title), summary)
    trigger.setAttribute('aria-expanded', 'false')
    trigger.setAttribute('aria-controls', nodes.map(node => node.id).join(' '))
    const toggle = open => {
      trigger.setAttribute('aria-expanded', String(open))
      nodes.forEach(node => node.classList.toggle('edit-folded', !open))
    }
    trigger.onclick = () => toggle(trigger.getAttribute('aria-expanded') !== 'true')
    toggle(false)
    form.querySelector('.modal-actions').before(trigger)
    controls[key] = summary
  }
  const selectedNames = selector => [...form.querySelectorAll(selector)].map(input => name(input)).filter(Boolean)
  function sync() {
    const value = key => field(key)?.value || ''
    const clock = prefix => value(prefix + '_hour') ? value(prefix + '_hour') + ':' + value(prefix + '_minute').padStart(2,'0') : ''
    const range = [clock('start'), clock('end')].filter(Boolean).join('–')
    controls.timing.textContent = [value('time_type'), value('time_type') !== '不指定' ? range : ''].filter(Boolean).join(' ')
    controls.timing.parentElement.hidden = Boolean(groupNodes.timing[0]?.closest('.hidden'))
    if (!mobile) {
      const extra = selectedNames('.service-extra-check-list input:checked')
      controls.settings.textContent = [value('repeat_mode'), ...extra].filter(Boolean).join('、')
      controls.notify.textContent = selectedNames('.pa-notification-group input[type=checkbox]:checked').join('、') || '未選擇'
    }
    const medical = groupNodes.followup[0]
    controls.followup.parentElement.hidden = !medical || medical.classList.contains('hidden')
    const person = field('medical_next_staff')
    controls.followup.textContent = [value('medical_next_date'), value('medical_register_no'), person?.value && person.selectedOptions[0]?.textContent.split('｜')[0]].filter(Boolean).join(' · ') || '未安排'
  }
  sync()
  form.addEventListener('change', () => queueMicrotask(sync))
  form.addEventListener('input', sync)
  form.addEventListener('invalid', event => {
    const group = event.target.closest('.edit-folded')?.dataset.editGroup
    if (group && form.dataset.currentCategory === '服務行程') controls[group].parentElement.click()
  }, true)
}

export function enhanceDesktopCreate(modal, staffDepartment=()=> ''){
  const form=modal.querySelector('form');if(!form||!desktop()||form.dataset.dcReady)return
  form.dataset.dcReady='1';form.classList.add('dc-choices')
  const create=form.id==='scheduleForm';if(create)form.classList.add('dc-layout-a')
  const syncs=[]
  // Only new desktop document deliveries are single-day; keep existing edit/mobile rules.
  if(create){
    const repeat=form.querySelector('#repeatModeSelect')
    const enforceDeliveryDay=()=>{
      if(!desktop()||form.dataset.currentCategory!=='證件交付'||!repeat)return
      if(repeat.value!=='單日'){repeat.value='單日';change(repeat)}
    }
    form.addEventListener('change',e=>{if(e.target===form.querySelector('#categorySelect'))enforceDeliveryDay()})
    enforceDeliveryDay()
  }
  const status=el('span','dc-status-badge','未完成')
  status.setAttribute('aria-label','執行狀態：未完成')
  if(create)modal.querySelector('.modal-header h3')?.append(status)
  const record=form.querySelector('.service-record-box'), need=record?.querySelector('[name="need_service_record"]')
  if(create&&need){
    const controls=el('div','dc-segments dc-record-choice')
    for(const [text,value] of [['需繳交',true],['無需繳交',false]]){
      const b=button(text);b.onclick=()=>{need.checked=value;change(need)};controls.append(b)
    }
    record.append(controls)
    syncs.push(()=>{[...controls.children].forEach((b,i)=>{b.setAttribute('aria-pressed',String(need.checked===(i===0)));b.disabled=need.disabled})})
  }
  const description=form.querySelector('textarea[name="description"]')
  const template=form.querySelector('#applyScheduleTypeContentBtn')
  const templateRow=template?.closest('.schedule-template-row')
  if(create&&description&&template&&templateRow){
    const label=description.closest('label'), heading=el('div','dc-content-heading')
    const caption=el('span','','內容'), shortcut=button('帶入對應內容','dc-button dc-content-shortcut')
    shortcut.title=templateRow.querySelector('span')?.textContent.trim()||''
    shortcut.onclick=e=>{e.preventDefault();template.click()}
    for(const n of [...label.childNodes])if(n.nodeType===Node.TEXT_NODE&&n.textContent.trim()==='內容')n.remove()
    heading.append(caption,shortcut);label.prepend(heading)
    syncs.push(()=>{shortcut.hidden=templateRow.classList.contains('hidden')||templateRow.classList.contains('compact-special-hidden')||template.classList.contains('hidden')})
  }
  for(const select of form.querySelectorAll('select')){
    if(select.multiple|| /(?:_hour|_minute)$/.test(select.name))continue
    const direct=['repeat_mode','time_type','has_documents','has_extra_schedule','leave_meeting_type','edit_leave_meeting_type','activity_scope','edit_activity_scope','next_action_type'].includes(select.name)||/(?:_time_type|_period)$/.test(select.name)
    const isStaff=/staff|executor|assignee|supervisor|proxy/.test(select.name)
    const isFieldLocation=select.name==='field_location_select'
    if(!create&&!direct&&!isStaff&&!isFieldLocation)continue
    const wrap=el('div',direct?'dc-segments':'dc-trigger-wrap')
    select.classList.add('dc-source');select.after(wrap)
    if(direct){
      const sync=()=>{const options=[...select.options];if(wrap.children.length!==options.length||options.some((o,i)=>wrap.children[i]?.dataset.value!==o.value)){wrap.replaceChildren(...options.map(o=>{const b=button(o.textContent.trim(),'dc-button');b.dataset.value=o.value;b.onclick=e=>{e.preventDefault();select.value=o.value;change(select)};return b}))}options.forEach((o,i)=>{const b=wrap.children[i];b.setAttribute('aria-pressed',String(o.value===select.value));b.disabled=select.disabled||o.disabled})}
      syncs.push(sync)
    }else{
      const b=button('','dc-trigger');wrap.append(b)
      const sync=()=>{b.textContent=select.selectedOptions[0]?.textContent.trim()||'請選擇';b.disabled=select.disabled}
      syncs.push(sync)
      b.onclick=e=>{e.preventDefault();popup(b,modal,select.closest('label')?.firstChild?.textContent.trim()||'選擇項目',(panel,dismiss)=>{
        const list=el('div','dc-options');const draw=q=>{list.replaceChildren();const groups=new Map();for(const o of [...select.options]){const text=o.textContent.trim(),label=isStaff?text.split('｜')[0]:text;if(!label.toLowerCase().includes(q))continue;const dept=isFieldLocation&&o.value?locationGroup(text):isStaff&&o.value?(text.split('｜')[1]?.trim()||staffDepartment(o.value)||'其他人員'):'';if(!groups.has(dept))groups.set(dept,[]);groups.get(dept).push([o,label])}for(const [dept,opts] of (isFieldLocation?locationGroups.filter(g=>groups.has(g)).map(g=>[g,groups.get(g)]):groups)){if(dept)list.append(el('div','dc-option-heading',dept));for(const [o,label] of opts){const item=button(label,'dc-option');item.disabled=o.disabled;item.setAttribute('aria-pressed',String(o.value===select.value));item.onclick=()=>{select.value=o.value;change(select);dismiss()};list.append(item)}}};if(isFieldLocation)panel.classList.add('dc-location-popup');search(panel,isStaff?'搜尋姓名':isFieldLocation?'搜尋地點名稱':'搜尋選項',draw);panel.append(list);draw('')
      },isStaff)}
    }
  }
  const types=[['#scheduleAssigneeBlock .checkbox-list','選擇人員'],['.edit-assignee-box .checkbox-list','選擇人員'],['details.field-staff-dropdown','選擇人員'],['.pa-supervisor-list','通知主管'],['.service-original-translator-direct-list','通知原翻譯'],['details.service-admin-dropdown:not(.maintenance-notify-dropdown)','通知行政'],['details.maintenance-notify-dropdown','通知相關人員'],['.service-extra-check-list','附加行程']]
  const sources=new Map()
  for(const [selector,title] of types)for(const source of form.querySelectorAll(selector))sources.set(source,title)
  for(const source of form.querySelectorAll('.pa-native-multi')){
    if(sources.has(source))continue
    const trigger=source.previousElementSibling
    const title=trigger?.getAttribute('aria-label')?.split('，')[0]||'選擇人員'
    sources.set(source,title)
  }
  for(const [source,title] of sources){
    if([...sources.keys()].some(p=>p!==source&&p.contains(source)))continue
    const people=!title.includes('部門')&&!title.includes('附加行程')
    const b=button('','dc-trigger dc-multi-trigger');source.before(b);source.classList.add('dc-source')
    const sync=()=>{const picked=[...source.querySelectorAll('input[type=checkbox]:checked')];b.textContent=picked.length?'已選 '+picked.length+(people?' 位｜':' 項｜')+picked.slice(0,2).map(name).join('、')+(picked.length>2?'…':''):title==='附加行程'?'選擇附加行程（選填）':title+'（未選）'}
    syncs.push(sync);b.onclick=()=>multi(b,modal,source,title,{group:people,extra:title.includes('附加行程'),staffDepartment})
  }
  // The original label/input remains clickable and keyboard accessible.
  for(const input of form.querySelectorAll('input[type=checkbox], input[type=radio]')){
    const label=input.closest('label')
    if(!label||input.closest('.dc-source,.pa-native-multi')||create&&input.closest('.service-record-box'))continue
    if(label.matches('.inline-check,.service-check')||input.type==='radio'||/document_items|delivery_items|repeat_weekdays/.test(input.name)){
      label.classList.add('dc-quick-label')
      label.closest('.inline-check-list')?.classList.add('dc-quick-list')
    }
  }
  if (form.id === 'editScheduleForm') enhanceServiceEditor(form)
  const sync=()=>syncs.forEach(fn=>fn())
  form.addEventListener('change',()=>queueMicrotask(sync));sync()
  modal.addEventListener('click',e=>{if(e.target.closest('#closeModalBtn,#cancelModalBtn'))activeClose?.()})
}
export function bindDesktopOverview(form){
  for(const details of form.querySelectorAll('[data-overview-filter-panel]')){
    const summary=details.querySelector('summary')
    summary.addEventListener('click',e=>{
      if(!desktop()||details.classList.contains('is-disabled-filter'))return
      e.preventDefault()
      const staff=details.dataset.overviewFilterPanel==='staff'
      multi(summary,form,details,staff?'選擇人員':'選擇部門',{overview:true,group:staff})
    })
  }
}

const listFilterBreakpoint = matchMedia('(min-width:769px) and (pointer:fine)')
const listFilterBindings = new WeakMap()
const filterTitles = {category: '類別', staffId: '執行者', status: '狀態'}

function openListFilter(select, trigger, title) {
  const staff = select.name === 'staffId'
  const host = select.closest('.content-card')
  popup(trigger, host, title, (panel, dismiss) => {
    panel.classList.add('dc-list-filter-popup')
    const list = el('div', 'dc-options')
    const draw = query => {
      const groups = new Map()
      for (const option of select.options) {
        const text = option.textContent.trim()
        if (!(text + ' ' + (option.dataset.department || '')).toLowerCase().includes(query)) continue
        const [label, department] = staff ? text.split('｜') : [text]
        const group = department || option.dataset.department || ''
        if (!groups.has(group)) groups.set(group, [])
        groups.get(group).push({option, label})
      }
      list.replaceChildren()
      for (const [group, entries] of groups) {
        if (group) list.append(el('div', 'dc-option-heading', group))
        for (const {option, label} of entries) {
          const item = button(label, 'dc-option')
          item.disabled = option.disabled
          item.setAttribute('aria-label', label)
          item.setAttribute('aria-pressed', String(option.selected))
          item.onclick = () => {
            select.value = option.value
            dismiss()
            trigger.focus()
            change(select)
            if (!trigger.isConnected) document.querySelector('#assignedTrackingCompletedFilter + .dc-list-filter')?.focus()
          }
          list.append(item)
        }
      }
      if (!list.children.length) list.append(el('p', 'dc-count', '沒有符合的選項'))
    }
    if (staff || ['category', 'scheduleType', 'department'].includes(select.name)) search(panel, staff ? '搜尋姓名或部門' : '搜尋' + title, draw)
    panel.append(list)
    draw('')
    if (!panel.querySelector('input')) list.querySelector('[aria-pressed=true]')?.focus({preventScroll:true})
  }, true)
}

export function bindDesktopListFilters() {
  const report = document.querySelector('form[data-desktop-report]')
  if (report) bindReportLayout(report)
  for (const select of document.querySelectorAll('#searchForm select, #assignedTrackingCompletedFilter, [data-desktop-report] select, .people-filter select')) {
    const binding = listFilterBindings.get(select)
    if (!listFilterBreakpoint.matches) {
      if (binding) {
        binding.trigger.remove()
        select.classList.remove('dc-list-source')
        select.removeEventListener('change', binding.sync)
        listFilterBindings.delete(select)
      }
      continue
    }
    if (binding) { binding.sync(); continue }
    const title = select.closest('form[data-desktop-report], .people-filter')
      ? select.closest('label').firstChild.textContent.trim()
      : filterTitles[select.name] || '完成狀態'
    const trigger = button('', 'dc-trigger dc-list-filter')
    const sync = () => {
      const value = select.selectedOptions[0]?.textContent.split('｜')[0] || '請選擇'
      trigger.textContent = value
      trigger.setAttribute('aria-label', title + '：' + value)
      trigger.disabled = select.disabled
    }
    trigger.setAttribute('aria-haspopup', 'dialog')
    trigger.setAttribute('aria-expanded', 'false')
    trigger.onclick = event => {
      event.preventDefault()
      openListFilter(select, trigger, title)
    }
    select.classList.add('dc-list-source')
    select.after(trigger)
    select.addEventListener('change', sync)
    listFilterBindings.set(select, {trigger, sync})
    sync()
  }
}
listFilterBreakpoint.addEventListener('change', bindDesktopListFilters)

const reportLayouts = new WeakMap()
const activeReportViews = new Map()

function bindReportLayout(form) {
  const restore = reportLayouts.get(form)
  if (!listFilterBreakpoint.matches) {
    if (restore) { restore(); reportLayouts.delete(form) }
    return
  }
  if (restore) return

  const page = form.closest('.content-card')
  const kind = form.dataset.desktopReport
  const stats = kind === 'stats'
  const actions = page.querySelector('.toolbar-actions')
  const reset = actions.querySelector(stats ? '#resetStatsFilterBtn' : '#resetServiceRecordFilterBtn')
  const download = form.querySelector(stats ? '#downloadStatsMonthDetailBtn' : '#downloadServiceRecordMonthDetailBtn')
  const sections = [...page.querySelectorAll(':scope > .clean-stats-section')]
  const views = sections.map(section => [section])
  if (!stats) {
    const heading = page.querySelector(':scope > .section-title-row')
    if (heading && heading.nextElementSibling) views.push([heading, heading.nextElementSibling])
  }
  if (!reset || !download || views.length !== 3) return

  const resetSlot = document.createComment('report reset')
  const downloadSlot = document.createComment('report download')
  reset.before(resetSlot)
  download.before(downloadSlot)
  const originalLabel = reset.textContent
  reset.textContent = '重設'
  reset.type = 'button'
  form.append(reset)
  actions.prepend(download)

  const names = stats ? ['行程類型', '部門', '人員'] : ['人員', '部門', '紀錄單明細']
  const nav = el('div', 'dc-report-views')
  nav.setAttribute('role','group')
  nav.setAttribute('aria-label','報表檢視')
  const selectView = index => {
    activeReportViews.set(kind, index)
    views.forEach((nodes, i) => {
      nodes.forEach(node => node.classList.toggle('dc-report-inactive', i !== index))
      nav.children[i].setAttribute('aria-pressed', String(i === index))
    })
  }
  names.forEach((label, index) => {
    const tab = button(label, 'dc-button')
    tab.onclick = () => selectView(index)
    nav.append(tab)
  })
  if (stats) form.before(nav)
  else sections[0].before(nav)
  selectView(activeReportViews.get(kind) || 0)

  reportLayouts.set(form, () => {
    nav.remove()
    views.flat().forEach(node => node.classList.remove('dc-report-inactive'))
    resetSlot.replaceWith(reset)
    downloadSlot.replaceWith(download)
    reset.textContent = originalLabel
  })
}
