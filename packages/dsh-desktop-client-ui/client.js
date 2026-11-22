window.__ModuleLoader__.load({
  id: 'dsh-desktop-client-ui',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const { MenuItemButton } = require('@deepseek-ai/dsh-client-ui-primitives')

    // The build copies the user's original gradient SVG without recoloring it.
    function DesktopBrandMark({ size = 28, className } = {}) {
      return React.createElement('img', {
        src: '/hqzyai-logomark.svg',
        width: size <= 24 ? 24 : 28,
        height: size <= 24 ? 24 : 28,
        className,
        alt: 'HQZY',
        draggable: false,
        style: { objectFit: 'contain', flexShrink: 0, display: 'block' }
      })
    }

    function DesktopBrandName() {
      return 'Huaqing Desktop'
    }

    function ConversationBrandMark(props) {
      return React.createElement('img', {
        src: '/hqzyai-logomark.svg',
        width: props?.size ?? 48,
        height: props?.size ?? 48,
        className: props?.className,
        alt: 'HQZY',
        draggable: false,
        style: { objectFit: 'contain', flexShrink: 0, display: 'block' }
      })
    }

    function OpenUnpreviewableFile({ absolutePath, openWorkspacePath }) {
      const [error, setError] = React.useState('')
      const label = document.documentElement.lang?.toLowerCase().startsWith('zh')
        ? '用本地应用打开'
        : 'Open with local app'
      return React.createElement(
        React.Fragment,
        null,
        React.createElement('button', {
          type: 'button',
          'data-textpreview-open-local': true,
          onClick: () => {
            setError('')
            void openWorkspacePath(absolutePath).catch((reason) => {
              setError(reason instanceof Error ? reason.message : String(reason))
            })
          }
        }, label),
        error && React.createElement('span', { role: 'alert' }, error)
      )
    }

    function DeleteSessionMenuItem({ sessionId, displayTitle, useMenuOpenState, deleteSession }) {
      const [, setMenuOpen] = useMenuOpenState()
      const chinese = document.documentElement.lang?.toLowerCase().startsWith('zh')
      const label = chinese ? '永久删除会话' : 'Delete session permanently'
      const warning = chinese
        ? `确定删除“${displayTitle || sessionId}”？工作区文件会保留。此操作无法撤销。`
        : `Delete “${displayTitle || sessionId}”? Workspace files are kept. This can’t be undone.`
      return React.createElement(MenuItemButton, {
        danger: true,
        onSelect: () => {
          setMenuOpen(false)
          if (!window.confirm(warning)) return
          void Promise.resolve().then(() => deleteSession(sessionId)).catch((reason) => {
            window.alert(reason instanceof Error ? reason.message : String(reason))
          })
        }
      }, label)
    }

    function OpenSessionFolderMenuItem({ sessionId, useMenuOpenState, openInFinder }) {
      const [, setMenuOpen] = useMenuOpenState()
      if (typeof window.dshDesktop?.openInFinder !== 'function') return null
      const chinese = document.documentElement.lang?.toLowerCase().startsWith('zh')
      const label = chinese ? '在文件管理器中打开' : 'Open in file manager'
      return React.createElement(MenuItemButton, {
        onSelect: () => {
          setMenuOpen(false)
          void Promise.resolve().then(() => openInFinder(sessionId)).catch((reason) => {
            window.alert(reason instanceof Error ? reason.message : String(reason))
          })
        }
      }, label)
    }

    function UnreadSessionMenuItem({ sessionId, unread, onUnreadChange, useMenuOpenState }) {
      const [, setMenuOpen] = useMenuOpenState()
      const chinese = document.documentElement.lang?.toLowerCase().startsWith('zh')
      return React.createElement(MenuItemButton, {
        onSelect: () => {
          setMenuOpen(false)
          onUnreadChange(sessionId, !unread)
        }
      }, unread ? (chinese ? '标为已读' : 'Mark as read') : (chinese ? '标为未读' : 'Mark as unread'))
    }

    // Consume the public Session feed, never scrape streaming conversation DOM.
    function createWorkflowFeed(source, publish, open) {
      const calls = new Map()
      const pending = new Map()
      let visible = []
      let lastSeq = -1
      const liveSince = Date.now()
      const completed = new Set(['oa.expense.amend', 'oa.expense.draft.fill', 'oa.expense.complete', 'oa.expense.home.draft', 'oa.expense.home.fill', 'oa.expense.itinerary.fill',
        'oa.expense.invoice.link', 'oa.expense.payment.fill', 'oa.workflow.draft.create', 'oa.workflow.travel.application.draft', 'oa.workflow.form.fill', 'oa.workflow.submit'])
      const details = new Set(['oa.workflow.detail', 'oa.workflow.request.get', 'oa.workflow.draft.inspect', 'oa.expense.inspect'])
      function accept(entry, live) {
        const event = entry.type === 'event' ? entry.event : null
        if (!event || event.seq <= lastSeq) return
        lastSeq = event.seq
        if (event.type === 'turn/start') visible = []
        if (event.type === 'tool/call' && event.data.name === 'huaqing_oa') {
          calls.set(event.data.callId, event.data.turn)
          if (calls.size > 256) calls.delete(calls.keys().next().value)
        }
        if (event.type === 'tool/result') {
          const message = event.data.message
          const callId = message?.toolCallId
          const turn = calls.get(callId)
          calls.delete(callId)
          if (turn === undefined || turn !== event.data.turn || message.isError) return
          for (const block of message.content ?? []) {
            if (block.type !== 'text') continue
            let result
            try { result = JSON.parse(block.text) } catch { continue }
            const link = result?.workflowLink
            const data = result?.envelope?.data
            if (!link || result.issue != null || result.envelope?.ok !== true || data?.dryRun === true) continue
            try {
              const url = new URL(link.url)
              if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
                  link.source !== 'oa-profile-weaver-e10' || !/^[1-9][0-9]{0,127}$/.test(link.requestId) ||
                  !url.pathname.endsWith(`/sp/workflow/flowpage/view/${link.requestId}`) ||
                  url.search !== `?requestId=${link.requestId}` || url.hash ||
                  ![data?.requestId, data?.targetRequestId].includes(link.requestId)) continue
            } catch { continue }
            const operation = result.envelope.operation
            const filled = completed.has(operation) && data.readback === 'live'
            const draft = operation === 'oa.expense.draft' && data.draftSaved === true && data.readback === 'live'
            if (!filled && !draft && !details.has(operation)) continue
            const form = { ...link, saved: filled || draft, title: data.requestName || link.requestId }
            const key = `${link.profile}:${link.requestId}`
            let turnForms = pending.get(turn)
            if (!turnForms) {
              turnForms = { saved: new Map(), details: new Map(), openUrl: null }
              pending.set(turn, turnForms)
              if (pending.size > 8) pending.delete(pending.keys().next().value)
            }
            if (form.saved) {
              turnForms.saved.delete(key)
              turnForms.saved.set(key, form)
              if (turnForms.saved.size > 8) turnForms.saved.delete(turnForms.saved.keys().next().value)
            } else if (turnForms.details.size < 2) {
              // One unique detail can be a standalone lookup. Two are enough to detect a search.
              turnForms.details.set(key, form)
            }
            if (live && filled && event.time >= liveSince) {
              turnForms.openUrl = form.url
            }
          }
        }
        if (event.type === 'turn/end') {
          const turnForms = pending.get(event.data.turn)
          pending.delete(event.data.turn)
          if (!turnForms) {
            visible = []
            return
          }
          visible = turnForms.saved.size
            ? [...turnForms.saved.values()].reverse()
            : turnForms.details.size === 1 ? [...turnForms.details.values()] : []
          if (live && event.data.reason?.kind === 'completed') return turnForms.openUrl
        }
      }
      function consume(entries, live) {
        const previous = visible
        let openUrl
        for (const entry of entries) openUrl = accept(entry, live) ?? openUrl
        if (visible !== previous && (visible.length || previous.length)) publish(visible)
        if (openUrl && visible.some(form => form.url === openUrl)) open?.(openUrl)
      }
      consume(source.getSnapshot().entries, false)
      return source.subscribe(() => {
        const window = source.getSnapshot()
        // Stream chunks do not scan history. Reconnect/prepend never reopen old forms.
        const live = window.change.kind === 'append'
        const entries = live ? window.change.entries : window.entries
        consume(entries, live)
      })
    }

    function WorkflowForms({ source, openForm, t }) {
      const [forms, setForms] = React.useState([])
      const [dismissed, setDismissed] = React.useState(() => new Set())
      const [error, setError] = React.useState('')
      const open = React.useCallback((url) => {
        setError('')
        try { openForm(url); return true } catch (reason) {
          setError(reason instanceof Error ? reason.message : String(reason))
          return false
        }
      }, [openForm])
      React.useEffect(() => {
        setForms([])
        return source && createWorkflowFeed(source, setForms, openForm ? open : undefined)
      }, [source, openForm, open])
      React.useEffect(() => { setDismissed(new Set()) }, [source])
      const visibleForms = forms.filter(form => !dismissed.has(form.url))
      if (!visibleForms.length) return null
      return React.createElement('section', { className: 'hq-workflow-forms', 'aria-label': t('heading') },
        React.createElement('div', { className: 'hq-workflow-heading' },
          React.createElement('strong', null, t('heading')),
          React.createElement('button', {
            type: 'button', className: 'hq-workflow-close', 'aria-label': t('close'), title: t('close'),
            onClick: () => setDismissed(previous => new Set([...previous, ...forms.map(form => form.url)]))
          }, '×')),
        ...visibleForms.map(form => React.createElement('div', { key: `${form.profile}:${form.requestId}`, className: 'hq-workflow-form' },
          React.createElement('div', { className: 'hq-workflow-description' },
            React.createElement('span', null, form.title),
            React.createElement('small', null, t(openForm
              ? (form.saved ? 'savedHint' : 'hint')
              : (form.saved ? 'savedWebHint' : 'webHint')))),
          React.createElement('a', {
            href: form.url,
            className: 'hq-workflow-open',
            ...(openForm ? {
              onClick: event => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                event.preventDefault()
                if (open(form.url)) setDismissed(previous => new Set([...previous, form.url]))
              }
            } : { target: '_blank', rel: 'noopener noreferrer' })
          }, t(openForm ? 'open' : 'webOpen')))),
        error && React.createElement('span', { role: 'alert' }, error))
    }

    const inject = ['slots', 'remote.session', 'sessions', 'uiWorkspace', 'theme']
    function apply(ctx) {
      ctx.inject(['locale', 'sidebarRight', 'sidebarRightTabs'], scope => {
        const ns = 'hq-workflow-forms'
        const nativeBrowser = window.dshDesktop?.protocolVersion === 1 &&
          typeof window.dshDesktop.browser?.acquire === 'function'
        scope.locale.register(ns, {
          zh: { heading: 'OA 表单', close: '关闭表单卡片', open: '打开表单 →', hint: '点击在内置浏览器查看、核对表单；首次使用需登录 OA', savedHint: '填写已保存并回读，点击核对；首次使用需登录 OA',
            webOpen: '在新标签页打开 ↗', webHint: '首次使用请在新标签页登录 OA，登录后继续查看表单。', savedWebHint: '表单已保存并回读，请在新标签页登录 OA 后核对。' },
          en: { heading: 'OA forms', close: 'Close form card', open: 'Open form →', hint: 'Review in the in-app browser. Sign in to OA on first use.', savedHint: 'Fields saved and read back. Review the form; sign in to OA on first use.',
            webOpen: 'Open in new tab ↗', webHint: 'Sign in to OA in the new tab to view the form.', savedWebHint: 'Form saved and read back. Sign in to OA in the new tab to review it.' }
        })
        scope.slots.inject('conversation.input.dock', () => scope.slots.register({
          name: 'conversation.input.dock', id: 'hq-workflow-forms', locale: ns,
          inject: sessionId => ({
            source: scope.sessions.binding(sessionId)?.eventSource,
            // OA sign-in needs top-level navigation on Web; only Desktop has a native browser.
            openForm: nativeBrowser ? url => {
              if (!scope.sidebarRightTabs.get('browser')) throw new Error('OA form browser is unavailable')
              scope.sidebarRight.openTab('browser', { params: { url } })
            } : undefined
          })
        }, WorkflowForms))
      })
      ctx.effect(() => {
        const data = document.getElementById('hqharness-ui-profile')
        if (!data?.textContent) throw new Error('HQHarness visual profile was not included in the application HTML')
        // The public theme layer composes and disposes with Harness light/dark/system.
        return ctx.theme.overrideTokens('dsh-desktop-client-ui', JSON.parse(data.textContent))
      })
      ctx.effect(() => {
        const id = 'dsh-desktop-preset-toolbar-style'
        if (document.getElementById(id)) return
        const style = document.createElement('style')
        style.id = id
        style.textContent = `
          html[data-platform] body [data-dsh-sidebar-root] { background:var(--dsw-specific-sidebar-fill); }
          .hq-workflow-forms { box-sizing:border-box; width:calc(100% - 2 * var(--dsh-composer-side-clearance)); max-width:var(--dsh-composer-card-max-width); align-self:center; padding:12px 16px; margin:4px auto 10px; border:1px solid var(--dsw-alias-state-business-primary); border-radius:12px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); }
          .hq-workflow-heading { display:flex; align-items:center; justify-content:space-between; gap:12px; }
          .hq-workflow-close { display:inline-flex; align-items:center; justify-content:center; flex-shrink:0; width:32px; height:32px; padding:0; border:0; border-radius:6px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:24px; cursor:pointer; }
          .hq-workflow-close:hover { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); }
          .hq-workflow-close:focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:2px; }
          .hq-workflow-form { display:flex; align-items:center; gap:12px; flex-wrap:wrap; margin-top:8px; }
          .hq-workflow-description { flex:1; min-width:160px; overflow-wrap:anywhere; }
          .hq-workflow-description small { display:block; color:var(--dsw-alias-label-secondary); margin-top:4px; }
          .hq-workflow-open { display:inline-flex; padding:10px 16px; border-radius:8px; background:var(--dsw-alias-button-primary-fill); color:var(--dsw-alias-label-primary-foreground); font-weight:600; text-decoration:none; }
          .hq-workflow-open:hover { text-decoration:underline; }
          .hq-workflow-open:focus-visible { outline:2px solid var(--dsw-alias-ui-focus-ring); outline-offset:3px; }
          [data-dsh-preset-heading] { display:flex; align-items:center; flex-wrap:wrap; gap:12px 16px; }
          [data-dsh-preset-heading] h2 { margin:0; }
          [data-dsh-preset-actions] { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin-left:auto; }
          [data-dsh-preset-actions] button { white-space:nowrap; }
          [data-dsh-preset-search] { margin-bottom:16px; }
          [data-dsh-preset-search] input[type=search] {
            box-sizing:border-box; width:100%; min-width:0; height:36px;
            border:1px solid var(--dsw-alias-ui-control-border); border-radius:var(--dsw-radius-md);
            background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary);
            padding:0 12px; font:inherit; font-size:14px;
          }
          [data-dsh-preset-search] input[type=search]::placeholder { color:var(--dsw-alias-label-caption); }
          [data-dsh-preset-search] input[type=search]:focus-visible {
            outline:2px solid var(--dsw-alias-ui-focus-ring); outline-offset:2px;
            background:var(--dsw-alias-bg-base);
          }
        `
        document.head.appendChild(style)
        return () => style.remove()
      })
      ctx.slots.inject('sidebar.brand.mark', () =>
        ctx.slots.inject('sidebar.brand.name', () =>
          ctx.slots.inject('conversation.hero.brand.mark', function* () {
            yield ctx.slots.register({ name: 'sidebar.brand.mark' }, DesktopBrandMark)
            yield ctx.slots.register({ name: 'sidebar.brand.name' }, DesktopBrandName)
            yield ctx.slots.register(
              { name: 'conversation.hero.brand.mark' },
              ConversationBrandMark
            )
          })
        )
      )
      ctx.slots.inject('sidebar.right.tab.document.unpreviewable', () =>
        ctx.slots.register({
          name: 'sidebar.right.tab.document.unpreviewable',
          id: 'desktop-open-local',
          inject: () => ({
            openWorkspacePath: (path) => ctx.remote.session.openWorkspacePath({ path })
          })
        }, OpenUnpreviewableFile)
      )
      ctx.slots.inject('sidebar.workspaces.session.menu.item', () =>
        ctx.slots.register({
          name: 'sidebar.workspaces.session.menu.item',
          id: 'desktop-delete-session',
          order: 900,
          inject: () => ({
            deleteSession: (sessionId) => {
              const workspace = ctx.get('uiWorkspace')
              if (!workspace) throw new Error('Workspace navigation is unavailable')
              return workspace.deleteSession(sessionId)
            }
          })
        }, DeleteSessionMenuItem)
      )
      ctx.slots.inject('sidebar.workspaces.session.menu.item', () =>
        ctx.slots.register({
          name: 'sidebar.workspaces.session.menu.item',
          id: 'desktop-open-session-folder',
          order: 800,
          inject: () => ({
            openInFinder: (sessionId) => {
              const cwd = ctx.get('sessions').list.getSnapshot().byId[sessionId]?.cwd
              if (!cwd) throw new Error('Session workspace directory is unavailable')
              return window.dshDesktop.openInFinder(cwd)
            }
          })
        }, OpenSessionFolderMenuItem)
      )
      ctx.slots.inject('sidebar.workspaces.session.menu.item', () =>
        ctx.slots.register({
          name: 'sidebar.workspaces.session.menu.item',
          id: 'desktop-unread-session',
          order: 350
        }, UnreadSessionMenuItem)
      )
    }

    exports.createWorkflowFeed = createWorkflowFeed
    exports.apply = apply
    exports.inject = inject
    return module.exports
  }
})
