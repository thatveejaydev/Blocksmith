let watching = false
function tick() {
  if (context) return
  sweep()
  const d = current()
  updatePanel(d)
  if (!online || !d?.watch || d.paused || watching) return
  watching = true
  enqueue(
    async () => {
      if (!online || !d.watch || d.paused || current() !== d) return
      const stamp = await io('stamp', ...d.deps)
      if (d.stamp === stamp && Date.now() - d.scanned < 10000) return
      d.stamp = stamp
      d.scanned = Date.now()
      const r = await sync(d, { automatic: true })
      if (r.status !== 'unchanged')
        logEvent(
          r.status === 'applied' ? 'Project refreshed' : 'Edit conflict',
          'Auto refresh',
          r.status === 'conflict',
        )
    },
    { deadline: Date.now() + 30000 },
  )
    .catch((e) => {
      d.issue = e.message
      d.stamp = null
    })
    .finally(() => {
      watching = false
    })
}
async function action(which, index) {
  ui.error = ''
  ui.notice = ''
  const d = current()
  if (which === 'connection') {
    if (enabled) stop()
    else {
      localStorage.setItem('lite_port', String(ui.port))
      enabled = true
      connect()
    }
    return
  }
  if (which === 'folder') {
    const f = Blockbench.pickDirectory({
      title: 'Allow Lite to read and export here',
    })
    if (f) {
      roots = [...new Set([...roots, local(f)])]
      ui.roots = [...roots]
      localStorage.setItem('lite_roots', JSON.stringify(roots))
    }
    return
  }
  if (which === 'remove') {
    roots.splice(index, 1)
    ui.roots = [...roots]
    localStorage.setItem('lite_roots', JSON.stringify(roots))
    return
  }
  if (!d) return
  if (which === 'pause') {
    d.paused = !d.paused
    d.stamp = null
    return
  }
  if (which === 'watch') {
    d.watch = !d.watch
    d.paused = false
    d.stamp = null
    return
  }
  if (which === 'history') {
    try {
      await historyList(d)
    } catch (e) {
      ui.error = e.message
    }
    return
  }
  if (!online) {
    ui.error = 'Server offline'
    return
  }
  const selected = ui.history[index]
  await enqueue(
    async () => {
      if (d !== current()) fail('busy')
      if (which === 'snapshot') {
        audit(d)
        if (Undo.current_save) fail('busy')
        await saveHistory(
          d.source,
          compiled(),
          'snapshot',
          snapshotInfo('Artist'),
        )
        logEvent('Saved snapshot')
        await historyList(d)
        return
      }
      if (which === 'export') return exportCopy(d, selected)
      if (which === 'incoming')
        return stage((await stable(d.source)).data, d.source, true)
      if (which === 'recover') {
        const item = selected
        if (item.source !== d.source) fail('unknown_project')
        const b = await io('recover', d.source, item.digest)
        return stage(b.toString(), d.source, true)
      }
      if (
        which === 'reload' &&
        !confirm(
          'Back up this model and replace the tab with the current disk version?',
        )
      )
        return
      const result = await sync(d, {}, d.source, which === 'reload')
      logEvent(
        'Refresh \u00b7 ' + result.status,
        'Artist',
        result.status === 'conflict',
      )
      if (ui.historyOpen) await historyList(d)
    },
    { deadline: Date.now() + 30000 },
  ).catch((e) => (ui.error = e.message))
}

function makePanel() {
  styles = Blockbench.addCSS(__PANEL_CSS__)
  return new Panel('blocksmith_lite', {
    name: 'Blocksmith Lite',
    icon: 'sync',
    resizable: true,
    growable: true,
    default_position: { slot: 'right_bar', height: 525 },
    component: {
      name: 'lite-panel',
      data() {
        return { ui }
      },
      computed: {
        instructionGroups() {
          return Object.entries({
            pending: 'Pending',
            working: 'In progress',
            interrupted: 'Interrupted',
            failed: 'Failed',
            completed: 'Completed',
            archived: 'Archived',
          })
            .map(([status, label]) => ({
              status,
              label,
              items: ui.instructions.filter((r) => r.status === status),
            }))
            .filter((g) => g.items.length)
        },
        sessionSummary() {
          const total = ui.sessions.length
          const denied = ui.sessions.filter((c) =>
            ui.blocked.includes(c.id),
          ).length
          return (
            quantity(total, 'session') +
            (denied ? ' (' + denied + ' blocked)' : '')
          )
        },
        active() {
          return ui.sessions.find((c) => c.id === ui.active) || null
        },
      },
      methods: {
        instructionAction,
        changeProtection,
        targetLabel,
        action,
        attach,
        sessionAccess,
        relative,
        modelText,
        compare,
        showPictures,
        removePicture,
        choose(pic) {
          ui.replacing = pic ? { key: ui.scope, id: pic.uuid } : null
          this.$refs.picker.click()
        },
      },
      template: __PANEL_HTML__,
    },
  })
}
