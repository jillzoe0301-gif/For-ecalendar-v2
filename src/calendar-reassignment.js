const desktop = matchMedia('(min-width: 769px)')
const dragDistance = 8
const cellSelector = '[data-staff-id]:is([data-week-date],[data-field-date])'
const cardSelector = 'button[data-view-schedule]'
let unbind = () => {}
let transferPointer = null

export function ownsCalendarReassignmentPointer(pointerId) {
  return transferPointer === pointerId
}

export function bindCalendarReassignment(root, options) {
  unbind()
  if (!root) return
  for (const cell of root.querySelectorAll(cellSelector)) {
    const staffId = cell.dataset.staffId
    for (const card of cell.querySelectorAll(cardSelector)) {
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
  const controller = new AbortController()
  const { signal } = controller
  let gesture = null
  let ghost = null
  let target = null
  let suppressClickUntil = 0
  let dialog = null
  let saving = false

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

  function openTransfer(source, destination) {
    if (dialog?.open) return
    const receiver = options.staff(destination.dataset.staffId)
    if (!receiver) return
    dialog = document.createElement('dialog')
    const panel = dialog
    panel.className = 'calendar-reassign-dialog'
    panel.setAttribute('aria-labelledby', 'calendar-reassign-title')
    panel.innerHTML = `
      <h3 id="calendar-reassign-title">轉派行程</h3>
      <strong data-transfer-title></strong>
      <p data-transfer-date></p>
      <div class="calendar-reassign-people">
        <div>原執行者<strong data-transfer-from></strong></div>
        <span aria-hidden="true">→</span>
        <div>新執行者<strong data-transfer-to></strong></div>
      </div>
      <label class="calendar-reassign-track"><input type="checkbox"> 原執行者需追蹤</label>
      <p data-transfer-status role="status"></p>
      <footer>
        <button type="button" class="secondary-btn" data-action="cancel">取消</button>
        <button type="button" class="secondary-btn" data-action="shared">共同執行</button>
        <button type="button" class="primary-btn" data-action="transfer">確認轉派</button>
      </footer>`
    panel.querySelector('[data-transfer-title]').textContent = source.row.title || '行程'
    panel.querySelector('[data-transfer-date]').textContent = [source.date, source.row.start_time?.slice(0, 5)].filter(Boolean).join(' ')
    panel.querySelector('[data-transfer-from]').textContent = options.staff(source.staffId)?.name || '原執行者'
    panel.querySelector('[data-transfer-to]').textContent = receiver.name
    const status = panel.querySelector('[data-transfer-status]')
    const checkbox = panel.querySelector('input')
    const shared = panel.querySelector('[data-action="shared"]')
    const alreadyExecutor = (source.row.schedule_assignees || []).some(
      item => item.staff_id === receiver.staff_id && !item.deleted_at && item.assignee_type === 'executor'
    )
    shared.disabled = alreadyExecutor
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
      const mode = action === 'shared' ? 'shared' : checkbox.checked ? 'track' : 'transfer'
      saving = true
      panel.querySelectorAll('button,input').forEach(control => { control.disabled = true })
      status.textContent = '正在儲存…'
      try {
        await options.save(source, receiver.staff_id, mode)
        panel.close()
        await options.refresh()
      } catch (error) {
        status.textContent = error?.message || '轉派失敗，請重新整理後再試。'
      } finally {
        saving = false
        panel.querySelectorAll('button,input').forEach(control => { control.disabled = false })
        shared.disabled = alreadyExecutor
      }
    })
    document.body.append(panel)
    panel.showModal()
  }

  const cellDate = cell => cell?.dataset.weekDate || cell?.dataset.fieldDate
  function activateDrag(source, x, y) {
    if (gesture !== source || !source.card.isConnected || source.active) return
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

  function destinationAt(x, y, source) {
    const cell = document.elementFromPoint(x, y)?.closest(cellSelector)
    return cell && root.contains(cell) && cellDate(cell) === source.date
      && cell.dataset.staffId !== source.staffId && options.staff(cell.dataset.staffId) ? cell : null
  }
  root.addEventListener('pointerdown', event => {
    if (!desktop.matches || event.pointerType !== 'mouse' || event.button !== 0 || dialog?.open) return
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
    setTarget(destinationAt(event.clientX, event.clientY, gesture))
  }, { capture: true, signal, passive: false })
  window.addEventListener('pointerup', event => {
    if (!gesture || event.pointerId !== gesture.pointer) return
    const source = gesture
    const destination = source.active ? destinationAt(event.clientX, event.clientY, source) : null
    clearGesture()
    if (!source.active) return
    suppressClickUntil = performance.now() + 400
    if (destination) openTransfer(source, destination)
  }, { signal })
  window.addEventListener('pointercancel', clearGesture, { signal })
  window.addEventListener('blur', clearGesture, { signal })
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && gesture) clearGesture()
  }, { signal })
  root.addEventListener('click', event => {
    if (performance.now() < suppressClickUntil) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }, { capture: true, signal })
  unbind = () => { controller.abort(); clearGesture(); dialog?.close() }
}
