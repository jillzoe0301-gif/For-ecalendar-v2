const desktop = matchMedia('(min-width: 769px)')
const dragDistance = 8
const cellSelector = '[data-staff-id]:is([data-week-date],[data-field-date])'
const cardSelector = 'button[data-view-schedule]'
let binding = null
let transferPointer = null

export function ownsCalendarReassignmentPointer(pointerId) {
  return transferPointer === pointerId
}

export function bindCalendarReassignment(root, options) {
  if (binding && (binding.root !== root || binding.sessionId !== options.sessionId)) {
    binding.unbind()
    binding = null
  }
  if (!root) return
  for (const cell of root.querySelectorAll(cellSelector)) {
    const staffId = cell.dataset.staffId
    for (const card of cell.querySelectorAll(cardSelector)) {
      card.querySelector('.calendar-transfer-tracker')?.remove()
      const row = options.schedule(card.dataset.viewSchedule)
      const people = row?.schedule_assignees || []
      if (!people.some(item => item.staff_id === staffId && !item.deleted_at && item.assignee_type === 'follow_up')) continue
      const names = people.filter(item => !item.deleted_at && item.assignee_type === 'executor')
        .map(item => item.staff_name || options.staff(item.staff_id)?.name).filter(Boolean)
      const label = document.createElement('span')
      label.className = 'calendar-transfer-tracker'
      label.textContent = names.length ? '追蹤｜' + [...new Set(names)].join('、') + '執行' : '追蹤'
      card.append(label)
    }
  }
  if (binding) {
    binding.options = options
    return
  }
  const controller = new AbortController()
  const state = { root, options, sessionId: options.sessionId, unbind: null }
  binding = state
  const { signal } = controller
  let gesture = null
  let ghost = null
  let target = null
  let suppressClickUntil = 0
  let dialog = null
  let saving = false
  let pendingDrop = null
  let dropTimer = null

  function setTarget(next) {
    if (target === next) return
    target?.classList.remove('calendar-reassign-target')
    target = next
    target?.classList.add('calendar-reassign-target')
  }

  function clearGesture() {
    if (gesture) clearTimeout(gesture.timer)
    gesture = null
    transferPointer = null
    setTarget(null)
    ghost?.remove()
    ghost = null
  }

  function openTransfer(source, drop) {
    if (dialog?.open) return
    const { options } = state
    const row = options.schedule(source.row.schedule_id)
    if (!row || !options.canReassign(row, source.staffId, source.date)) {
      window.alert('這筆行程已有異動，請重新整理後再轉派。')
      return
    }
    const choices = new Map()
    for (const cell of root.querySelectorAll(cellSelector)) {
      const id = cell.dataset.staffId
      const staff = options.staff(id)
      if (staff && id !== source.staffId) choices.set(id, staff)
    }
    dialog = document.createElement('dialog')
    const panel = dialog
    panel.className = 'calendar-reassign-dialog'
    panel.setAttribute('aria-labelledby', 'calendar-reassign-title')
    panel.innerHTML = `
      <header class="calendar-reassign-heading">
        <h3 id="calendar-reassign-title">轉派行程</h3>
        <button type="button" class="calendar-reassign-close" data-action="cancel" aria-label="關閉轉派視窗">×</button>
      </header>
      <div class="calendar-reassign-content">
        <div class="calendar-reassign-summary">
          <strong data-transfer-title></strong>
          <p data-transfer-date></p>
        </div>
        <div class="calendar-reassign-people">
          <div class="calendar-reassign-person">
            <span class="calendar-reassign-label">原執行者</span>
            <strong data-transfer-from></strong>
          </div>
          <span class="calendar-reassign-arrow" aria-hidden="true">→</span>
          <div class="calendar-reassign-person">
            <label class="calendar-reassign-label" for="calendar-reassign-recipient">接手同仁</label>
            <select id="calendar-reassign-recipient" data-transfer-to></select>
          </div>
        </div>
        <label class="calendar-reassign-track">
          <input type="checkbox" data-transfer-track>
          <span>原執行者需追蹤</span>
        </label>
        <p class="calendar-reassign-hint">保留原行程日期與時間</p>
        <p data-transfer-status role="status"></p>
      </div>
      <footer class="calendar-reassign-actions">
        <button type="button" data-action="cancel">取消</button>
        <button type="button" data-action="shared">共同執行</button>
        <button type="button" data-action="transfer">確認轉派</button>
      </footer>`
    panel.querySelector('[data-transfer-title]').textContent = source.row.title || '行程'
    panel.querySelector('[data-transfer-date]').textContent = [source.date, source.row.start_time?.slice(0, 5)].filter(Boolean).join(' ')
    panel.querySelector('[data-transfer-from]').textContent = options.staff(source.staffId)?.name || '原執行者'
    const receiverSelect = panel.querySelector('[data-transfer-to]')
    receiverSelect.add(new Option('請選擇同仁', ''))
    for (const [id, staff] of choices) {
      receiverSelect.add(new Option(staff.name, id))
    }
    receiverSelect.value = choices.has(drop.staffId) ? drop.staffId : ''
    const status = panel.querySelector('[data-transfer-status]')
    const checkbox = panel.querySelector('[data-transfer-track]')
    const shared = panel.querySelector('[data-action="shared"]')
    const transfer = panel.querySelector('[data-action="transfer"]')
    status.textContent = drop.message || ''

    function updateActions() {
      const id = receiverSelect.value
      const alreadyExecutor = (row.schedule_assignees || []).some(
        item => item.staff_id === id && !item.deleted_at && item.assignee_type === 'executor'
      )
      shared.disabled = saving || !id || alreadyExecutor
      transfer.disabled = saving || !id
    }

    receiverSelect.addEventListener('change', () => {
      status.textContent = ''
      delete status.dataset.error
      updateActions()
    })
    updateActions()
    panel.addEventListener('cancel', event => {
      if (saving) event.preventDefault()
    })
    panel.addEventListener('close', () => {
      panel.remove()
      if (dialog === panel) dialog = null
    })
    panel.addEventListener('click', async event => {
      const action = event.target.closest('button[data-action]')?.dataset.action
      if (!action || saving) return
      if (action === 'cancel') { panel.close(); return }
      const receiver = choices.get(receiverSelect.value)
      if (!receiver) return
      const mode = action === 'shared' ? 'shared' : checkbox.checked ? 'track' : 'transfer'
      saving = true
      panel.querySelectorAll('button,input,select').forEach(control => { control.disabled = true })
      delete status.dataset.error
      status.textContent = '正在儲存…'
      try {
        await options.save(source, receiver.staff_id, mode)
        panel.close()
        await options.refresh()
      } catch (error) {
        status.dataset.error = 'true'
        status.textContent = error?.message || '轉派失敗，請重新整理後再試。'
      } finally {
        saving = false
        panel.querySelectorAll('button,input,select').forEach(control => { control.disabled = false })
        updateActions()
      }
    })
    document.body.append(panel)
    panel.showModal()
  }

  const cellDate = cell => cell?.dataset.weekDate || cell?.dataset.fieldDate
  function activateDrag(source, x, y) {
    if (gesture !== source || source.active) return
    clearTimeout(source.timer)
    source.active = true
    ghost = document.createElement('div')
    ghost.className = 'calendar-reassign-ghost'
    ghost.textContent = source.row.title || '行程'
    document.body.append(ghost)
    moveGhost(x, y)
  }

  function moveGhost(x, y) {
    ghost.style.transform = 'translate(' + (x + 12) + 'px,' + (y + 12) + 'px)'
  }

  function findDropCell(event) {
    const nodes = [...document.elementsFromPoint(event.clientX, event.clientY), event.target]
    for (const node of nodes) {
      const cell = node?.closest?.(cellSelector)
      if (cell && root.contains(cell)) return cell
    }
    return null
  }

  function getDrop(event, source) {
    const cell = findDropCell(event)
    if (!cell) return { message: '沒有抓到同仁的行程格，請從下方選擇。' }
    if (cellDate(cell) !== source.date) return { message: '轉派會保留原日期，請選擇接手同仁。' }
    const staffId = cell.dataset.staffId
    if (staffId === source.staffId) return { message: '請選擇另一位同仁。' }
    if (!state.options.staff(staffId)) return { message: '這個格子無法轉派，請選擇其他同仁。' }
    return { cell, staffId }
  }

  function finishDrop() {
    if (!pendingDrop) return
    clearTimeout(dropTimer)
    const { source, drop } = pendingDrop
    pendingDrop = null
    openTransfer(source, drop)
  }
  root.addEventListener('pointerdown', event => {
    if (!desktop.matches || event.pointerType !== 'mouse' || event.button !== 0 || dialog?.open || pendingDrop) return
    suppressClickUntil = 0
    const { options } = state
    const card = event.target.closest(cardSelector)
    const cell = card?.closest(cellSelector)
    if (!cell) return
    const row = options.schedule(card.dataset.viewSchedule)
    const staffId = cell.dataset.staffId
    const date = cellDate(cell)
    if (!row || !options.canReassign(row, staffId, date)) return
    clearGesture()
    const start = { row, card, staffId, date, pointer: event.pointerId, x: event.clientX, y: event.clientY, active: false }
    gesture = start
    transferPointer = event.pointerId
    start.timer = setTimeout(() => activateDrag(start, start.x, start.y), 320)
  }, { capture: true, signal })
  const preventNativeDrag = event => {
    if (gesture) event.preventDefault()
  }
  root.addEventListener('dragstart', preventNativeDrag, { signal })
  root.addEventListener('selectstart', preventNativeDrag, { signal })

  window.addEventListener('pointermove', event => {
    if (!gesture || event.pointerId !== gesture.pointer) return
    if (!gesture.active && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) >= dragDistance) {
      activateDrag(gesture, event.clientX, event.clientY)
    }
    if (!gesture.active) return
    event.preventDefault()
    moveGhost(event.clientX, event.clientY)
    setTarget(getDrop(event, gesture).cell || null)
  }, { capture: true, signal, passive: false })
  window.addEventListener('pointerup', event => {
    if (!gesture || event.pointerId !== gesture.pointer) return
    const source = gesture
    const drop = source.active ? getDrop(event, source) : null
    clearGesture()
    if (!drop) return
    event.preventDefault()
    suppressClickUntil = performance.now() + 400
    pendingDrop = { source, drop }
    dropTimer = setTimeout(finishDrop, 50)
  }, { capture: true, signal })
  window.addEventListener('pointercancel', clearGesture, { signal })
  window.addEventListener('blur', clearGesture, { signal })
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && gesture) clearGesture()
  }, { signal })
  root.addEventListener('click', event => {
    if (performance.now() < suppressClickUntil) {
      event.preventDefault()
      event.stopImmediatePropagation()
      finishDrop()
    }
  }, { capture: true, signal })
  state.unbind = () => {
    controller.abort()
    clearGesture()
    clearTimeout(dropTimer)
    pendingDrop = null
    dialog?.close()
  }
}
