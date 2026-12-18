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
      localStorage.setItem('blocksmith_port', String(ui.port))
      enabled = true
      connect()
    }
    return
  }
  if (which === 'folder' || which === 'showFolder') {
    try {
      const tab = Project
      const folder = workingDirectory(tab)
      if (which === 'showFolder') {
        if (folder) Filesystem.showFileInFolder(folder)
        return
      }
      const selected = Blockbench.pickDirectory({
        title: 'Choose the working directory for Blocksmith',
        startpath: folder || undefined,
      })
      if (selected && tab === Project) ui.workspace = chooseDirectory(tab, selected)
    } catch (e) {
      ui.error = e.message
    }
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
  return new Panel('blocksmith', {
    name: 'Blocksmith',
    icon: 'sync',
    resizable: true,
    growable: true,
    default_position: { slot: 'right_bar', height: 525 },
    component: {
      name: 'blocksmith-panel',
      data() {
        const saved = localStorage.getItem('blocksmith_tab')
        return {
          ui,
          purposeGroups: referencePurposeGroups,
          pictureDraft: null,
          tab: ['Project', 'Activity'].includes(saved) ? saved : 'Instruct',
          drawer: '',
          menu: '',
          showPast: false,
        }
      },
      computed: {
        currentTab() {
          return !ui.managed && this.tab === 'Instruct' ? 'Project' : this.tab
        },
        pendingCount() {
          return ui.instructions.filter((r) => r.status === 'pending').length
        },
        pastCount() {
          return ui.instructions.filter((r) =>
            ['completed', 'archived'].includes(r.status),
          ).length
        },
        errors() {
          return ui.events.filter((e) => e.error).length
        },
        activity() {
          const groups = []
          for (const event of ui.events) {
            const last = groups.at(-1)
            if (
              last &&
              last.title === event.title &&
              last.who === event.who &&
              last.error === event.error
            )
              last.count++
            else groups.push({ ...event, count: 1 })
          }
          return groups
        },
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
              past: ['completed', 'archived'].includes(status),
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
      watch: {
        'ui.handle'() {
          this.$refs.pictureEditor?.close()
          this.pictureDraft = null
          this.menu = ''
          this.showPast = false
        },
      },
      methods: {
        switchTab(tab) {
          this.drawer = ''
          this.menu = ''
          this.tab = tab
          localStorage.setItem('blocksmith_tab', tab)
        },
        toggleDrawer(name) {
          this.drawer = this.drawer === name ? '' : name
        },
        toggleProtection() {
          const d = current()
          if (!d || d.handle !== ui.handle) return
          const previous = ui.selectionLock
          updateInstructions(d)
          if (!ui.selectionLabel || previous !== ui.selectionLock) return
          if (previous && previous !== 'Protected')
            return this.switchTab('Project')
          changeProtection(previous ? 'unlock' : 'protect')
          updateInstructions(d)
        },
        addDraft() {
          if (ui.draft.trim() && ui.selectionLabel) instructionAction('add')
        },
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
        editPicture(pic) {
          this.pictureDraft = {
            key: ui.scope, uuid: pic.uuid, name: pic.name, notes: pic.notes,
            selected: pic.purposes.filter(p => referencePurposes.includes(p)),
            custom: pic.purposes.filter(p => p !== 'General reference' &&
              !referencePurposes.includes(p)).join(', '),
            error: '', saving: false,
          }
          this.$refs.pictureEditor.showModal()
          this.$nextTick(() => this.$refs.pictureName?.focus())
        },
        async savePicture() {
          const draft = this.pictureDraft
          if (!draft || draft.saving) return
          const name = draft.name.trim()
          const custom = draft.custom.split(',').map(p => p.trim()).filter(Boolean)
          const purposes = [...new Set([...draft.selected, ...custom])]
          if (!name) return draft.error = 'Enter a name.'
          if (purposes.length > 24 || purposes.some(p => p.length > 60))
            return draft.error = 'Use up to 24 purposes, each at most 60 characters.'
          draft.saving = true
          const saved = await updatePicture(draft.key, draft.uuid, {
            name, notes: draft.notes.trim(),
            purposes: purposes.length ? purposes : ['General reference'],
          })
          draft.saving = false
          if (draft !== this.pictureDraft) return
          if (saved) this.$refs.pictureEditor.close()
          else draft.error = ui.error
        },
        choose(pic) {
          ui.replacing = pic ? { key: ui.scope, id: pic.uuid } : null
          this.$refs.picker.click()
        },
      },
      template: __PANEL_HTML__,
    },
  })
}
