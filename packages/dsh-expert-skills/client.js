window.__ModuleLoader__.load({
  id: 'dsh-expert-skills',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const ns = 'dsh-expert-skills'
    const dictionaries = {
      zh: { title: '专家技能', search: '搜索专家技能', close: '关闭', empty: '没有匹配的专家技能', workspace: '选择提示词要填入的工作区', failed: '当前输入框无法写入，请稍后再试。' },
      en: { title: 'Expert skills', search: 'Search expert skills', close: 'Close', empty: 'No matching expert skills', workspace: 'Choose a workspace for this prompt', failed: 'The composer is unavailable. Try again shortly.' }
    }

    // The card copy, artwork, order and starter prompts ship together in this package.
    const cards = [
      {
        id: "oa-travel-expense",
        icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\" role=\"img\" aria-label=\"receipt\"><rect width=\"64\" height=\"64\" rx=\"16\" fill=\"#2563eb\"/><g fill=\"none\" stroke=\"#fff\" stroke-width=\"2.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M21 15h22v36l-5-3-6 3-6-3-5 3z\"/><path d=\"M27 24h10m-10 8h10m-10 8h6\"/></g></svg>",
        zh: {"description": "整理发票、行程与特殊情况，生成可核对的 OA 报销草稿。", "subtitle": "差旅报销专员", "tags": ["票据整理", "行程核对", "OA 草稿"], "title": "差旅报销"},
        en: {"description": "Organize receipts, itinerary details, and exceptions into a reviewable OA draft.", "subtitle": "Travel expense specialist", "tags": ["Receipts", "Itinerary", "OA draft"], "title": "Travel expense"},
        prompt: "帮我处理这次差旅报销，并创建保存为草稿。\n出差事由：【简要说明】\n相关材料：【请上传出行发票、住宿发票等发票，及行程单等其他附件】\n出发/到达时间：【往返出差地的具体出发到达时间，若材料里有可不填】\n特殊情况（没有可不填）：【如多人同行、工作餐、公司供车、自驾、部分报销、退改签、个人绕行等】\n请优先从材料、OA 信息和已有业务记忆中自动整理；执行完汇报给我。"
      },
      {
        id: "oa-home-travel-expense",
        icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\" role=\"img\" aria-label=\"home\"><rect width=\"64\" height=\"64\" rx=\"16\" fill=\"#0f766e\"/><g fill=\"none\" stroke=\"#fff\" stroke-width=\"2.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"m15 30 17-15 17 15M21 26v23h22V26M29 49V36h7v13\"/></g></svg>",
        zh: {"description": "整理车票、发票、居住地与特殊情况，生成可核对的 OA 报销草稿。", "subtitle": "往返居住地报销专员", "tags": ["票据整理", "居住地核对", "OA 草稿"], "title": "往返居住地报销"},
        en: {"description": "Organize tickets, invoices, home location, and exceptions into a reviewable OA draft.", "subtitle": "Home travel expense specialist", "tags": ["Tickets", "Home location", "OA draft"], "title": "Home travel expense"},
        prompt: "帮我办理本次往返居住地报销，并创建保存为草稿。\n\n报销事由：【如无特殊说明可不填，默认“往返居住地报销”】\n居住地：【城市；如 OA 中已有可靠历史记录可不填】\n相关材料：【请上传车票、发票、改签或退票凭证及其他附件】\n实报金额或特殊说明（没有可不填）：【如按二等座金额报销、存在改签费、退票费、无票费用等】\n\n请优先从我上传的材料、OA 信息、已有业务记忆和有效历史报销记录中自动整理行程、金额、申请单位、收款账户等信息。能够安全判断的内容请直接处理；无法合法确定的内容保留为未决项。完成后汇报草稿编号、保存结果、自动判断内容和未决事项。"
      },
      {
        id: "oa-reception-expense",
        icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\" role=\"img\" aria-label=\"hospitality\"><rect width=\"64\" height=\"64\" rx=\"16\" fill=\"#b45309\"/><g fill=\"none\" stroke=\"#fff\" stroke-width=\"2.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M16 36h32M19 36a13 13 0 0 1 26 0M14 44h36M32 19v4\"/><circle cx=\"32\" cy=\"17\" r=\"2\"/></g></svg>",
        zh: {"description": "整理接待事项、费用和票据，核对报销信息，生成业务接待报销草稿。", "subtitle": "OA 业务专家", "tags": ["接待费用", "票据整理", "报销填报"], "title": "业务接待报销"},
        en: {"title": "Business reception reimbursement", "subtitle": "Reception expense specialist", "description": "Organize reception expenses and invoices to prepare a reimbursement draft.", "tags": ["Reception expenses", "Invoices", "Reimbursement"]},
        prompt: "先从技能列表找到并加载当前已安装的业务接待报销专家技能，按其客户端新建草稿流程处理本次上传材料，不搜索旧任务或旧版本目录。请根据本次上传的材料办理业务接待报销，自动核对当前 OA 环境、本人身份、接待事由、票据和收款信息，一次准备完整信息，创建并保存未提交草稿，独立回查一致后报告单号。材料里已有的信息不要重复询问；确实缺失的必填信息集中询问一次。"
      },
      {
        id: "oa-business-travel-application",
        icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\" role=\"img\" aria-label=\"plane\"><rect width=\"64\" height=\"64\" rx=\"16\" fill=\"#4f46e5\"/><g fill=\"none\" stroke=\"#fff\" stroke-width=\"2.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"m14 31 15-3 5-14 5 1-2 14 13 7-1 4-14-3-8 11-4-1 4-13-12 1z\"/></g></svg>",
        zh: {"description": "整理出差事由、人员和行程，核对申请信息，生成差旅申请草稿。", "subtitle": "OA 业务专家", "tags": ["出差申请", "行程安排", "人员信息"], "title": "差旅申请"},
        en: {"title": "Business travel application", "subtitle": "Travel application specialist", "description": "Prepare a travel application using the itinerary and traveler details.", "tags": ["Travel applications", "Itinerary", "Travelers"]},
        prompt: "帮我办理差旅申请，核对材料和业务信息，创建并保存未提交草稿，回查一致后汇报结果。"
      },
      {
        id: "project-assessment",
        icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\" role=\"img\" aria-label=\"chart\"><rect width=\"64\" height=\"64\" rx=\"16\" fill=\"#15803d\"/><g fill=\"none\" stroke=\"#fff\" stroke-width=\"2.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M17 16v33h33M25 41v-9m10 9V25m10 16V20M23 25l10-7 10-4\"/></g></svg>",
        zh: {"description": "核验主体及核心人员风险，评估业务、技术、客户与市场。", "subtitle": "投前研判专家", "tags": ["工商核验", "风险识别", "推进建议"], "title": "项目研判"},
        en: {"description": "Verify entity and key-person risks, then assess the business, technology, customers, and market.", "subtitle": "Pre-investment analyst", "tags": ["Entity checks", "Risk review", "Recommendation"], "title": "Project assessment"},
        prompt: "请基于我上传的【项目BP、立项说明书、项目简报、访谈纪要或财务材料】，对【项目名称/公司名称】开展投前项目研判。请核验主体及核心人员的工商、股权、司法与合规风险，进一步评估业务真实性、产品技术、客户商业化、行业空间和竞争格局；输出红线结论、关键证据、待核实问题、需补充材料和是否建议继续推进的意见。"
      },
      {
        id: "investment-contract-review",
        icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\" role=\"img\" aria-label=\"scales\"><rect width=\"64\" height=\"64\" rx=\"16\" fill=\"#7c3aed\"/><g fill=\"none\" stroke=\"#fff\" stroke-width=\"2.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M32 15v34M22 49h20M17 23h30M22 23l-8 15h16zm20 0-8 15h16zM14 38q8 10 16 0m4 0q8 10 16 0\"/></g></svg>",
        zh: {"description": "联合审查交易文件包，核对关键条款并输出批注版合同。", "subtitle": "投资法务专家", "tags": ["跨文件核对", "法律风险", "DOCX 批注"], "title": "投资合同审核"},
        en: {"description": "Review the transaction file set together, reconcile key terms, and deliver annotated contracts.", "subtitle": "Investment legal specialist", "tags": ["Cross-file review", "Legal risk", "DOCX comments"], "title": "Investment contract review"},
        prompt: "请将全部附件视为同一交易文件包进行联合审查，核对各文件之间的主体、金额、估值、持股比例、权利义务和效力顺序。结合知识库核验法律问题，在相关问题原句或最小必要短语上添加批注，不修改合同正文。完成后交付每份合同对应的批注版docx。"
      },
      {
        id: "document-drafting",
        icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\" role=\"img\" aria-label=\"pen\"><rect width=\"64\" height=\"64\" rx=\"16\" fill=\"#be185d\"/><g fill=\"none\" stroke=\"#fff\" stroke-width=\"2.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M41 16 19 38l-3 12 12-3 22-22zM36 21l9 9M19 38l9 9M34 49h15\"/></g></svg>",
        zh: {"description": "从企业及项目材料提取信息，按模板生成规范 Word 文档。", "subtitle": "项目文书专家", "tags": ["模板填充", "数据校验", "Word 交付"], "title": "文书起草"},
        en: {"description": "Extract company and project facts and produce a standardized Word document from the template.", "subtitle": "Project documentation specialist", "tags": ["Template filling", "Data checks", "Word delivery"], "title": "Document drafting"},
        prompt: "请基于我上传的企业及项目材料，按项目立项材料征集模板生成一份 Word 文档。请提取已有信息并保留缺失项待补充，识别公司名称，重点涵盖项目基本情况、团队、主营业务、市场与技术、融资及财务客户信息；严格按照真实Word模板填充，统一金额、比例、日期和年度口径，并检查字段完整性及数据一致性。材料没有支持的信息请明确留空，不要编造未经材料支持的事实或财务数据。"
      },
    ]
    for (const card of cards) {
      for (const lang of ['zh', 'en']) {
        for (const key of ['title', 'subtitle', 'description']) dictionaries[lang][card.id + '.' + key] = card[lang][key]
        card[lang].tags.forEach((tag, index) => { dictionaries[lang][card.id + '.tag' + index] = tag })
      }
    }

    const styles = `
      .hq-expert-trigger,.hq-expert-close,.hq-expert-card,.hq-expert-search { font:inherit; color:var(--dsw-alias-label-primary); }
      .hq-expert-trigger,.hq-expert-close { background:transparent; border:1px solid var(--dsw-alias-border-primary); border-radius:6px; cursor:pointer; padding:4px 9px; white-space:nowrap; }
      .hq-expert-dialog { box-sizing:border-box; color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-layer-1); width:min(48rem,94vw); max-height:80vh; overflow:auto; padding:18px; border:1px solid var(--dsw-alias-border-primary); border-radius:12px; }
      .hq-expert-dialog::backdrop { background:var(--dsw-alias-mask-default, color-mix(in srgb, var(--dsw-alias-label-primary) 30%, transparent)); }
      .hq-expert-heading { display:flex; align-items:center; justify-content:space-between; gap:12px; }
      .hq-expert-heading h2 { margin:0; font-size:1.05rem; }
      .hq-expert-search { box-sizing:border-box; width:100%; margin:12px 0; padding:8px; background:var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-primary); border-radius:6px; }
      .hq-expert-list { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,17rem),1fr)); gap:8px; }
      .hq-expert-card { text-align:start; display:grid; grid-template-columns:26px 1fr; gap:4px 8px; align-content:start; cursor:pointer; padding:12px; border:1px solid var(--dsw-alias-border-primary); border-radius:8px; background:var(--dsw-alias-bg-layer-2); }
      .hq-expert-card:is(:hover,:focus-visible),.hq-expert-trigger:focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); }
      .hq-expert-card img { width:24px; height:24px; grid-row:span 2; }
      .hq-expert-card small,.hq-expert-tags { color:var(--dsw-alias-label-secondary); }
      .hq-expert-desc,.hq-expert-tags { grid-column:1/-1; font-size:.8rem; }
      .hq-expert-tags { display:flex; flex-wrap:wrap; gap:8px; }
    `

    // Picking a template preserves both selected text and attachment chips.
    function insertionPoint(actions) {
      const span = actions.captureInsertion()
      return { ...span, start:span.end }
    }

    function Picker({ sessionId, inputActions, focusEditor, prepareSession, pending, t }) {
      const dialog = React.useRef(null)
      const search = React.useRef(null)
      const insertion = React.useRef(null)
      const [query, setQuery] = React.useState('')
      const [choice, setChoice] = React.useState(null)
      const [error, setError] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const id = React.useId()

      React.useEffect(() => {
        // A session-less home screen has no editable composer until DSH opens a workspace.
        const prompt = pending.get(sessionId)
        if (prompt && inputActions) {
          pending.delete(sessionId)
          if (inputActions.insertText(prompt, insertionPoint(inputActions))) focusEditor()
          else { setError(true); dialog.current?.showModal() }
        }
      }, [sessionId, inputActions, pending, focusEditor])

      function open() {
        insertion.current = inputActions && insertionPoint(inputActions)
        setQuery('')
        setChoice(null)
        setError(false)
        dialog.current.showModal()
        search.current?.focus()
      }
      async function select(card, workspaceId) {
        if (busy) return
        if (inputActions) {
          if (!inputActions.insertText(card.prompt, insertion.current)) {
            insertion.current = insertionPoint(inputActions)
            setError(true)
            return
          }
          dialog.current.close()
          focusEditor()
          return
        }
        setBusy(true)
        try {
          const workspaces = await prepareSession(card.prompt, workspaceId)
          if (workspaces) setChoice({ card, workspaces })
        }
        catch { setError(true) }
        finally { setBusy(false) }
      }

      const term = query.trim().toLowerCase()
      const elements = cards.map(card => {
        const label = key => t(card.id + '.' + key)
        const tags = card.zh.tags.map((_, index) => label('tag' + index))
        const title = label('title'), subtitle = label('subtitle'), description = label('description')
        if (term && ![card.id, title, subtitle, description, ...tags].some(v => v.toLowerCase().includes(term))) return null
        return h('button', { key:card.id, type:'button', className:'hq-expert-card', 'aria-label':title, disabled:busy, onClick:() => select(card) },
          h('img', { alt:'', src:'data:image/svg+xml,' + encodeURIComponent(card.icon) }),
          h('strong', null, title), h('small', null, subtitle),
          h('span', { className:'hq-expert-desc' }, description),
          h('span', { className:'hq-expert-tags' }, ...tags.map(tag => h('span', {key:tag}, tag))))
      }).filter(Boolean)
      return h(React.Fragment, null,
        h('button', { type:'button', className:'hq-expert-trigger', 'aria-haspopup':'dialog', onClick:open }, t('title')),
        h('dialog', { ref:dialog, className:'hq-expert-dialog', 'aria-labelledby':id,
          onKeyDownCapture:e => {
            if (e.key !== 'Escape') return
            e.preventDefault()
            e.stopPropagation()
            if (!busy) dialog.current.close()
          },
          onCancel:e => { if (busy) e.preventDefault() },
          onClick:e => { if (e.target === dialog.current && !busy) {
            const r = dialog.current.getBoundingClientRect()
            if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.current.close()
          } } },
          h('header', {className:'hq-expert-heading'}, h('h2', {id}, t('title')), h('button', {type:'button', className:'hq-expert-close', disabled:busy, onClick:() => dialog.current.close()}, t('close'))),
          choice ? h('p', null, t('workspace')) : h('input', {ref:search, className:'hq-expert-search', type:'search', placeholder:t('search'), 'aria-label':t('search'), value:query, onChange:e => setQuery(e.target.value)}),
          error && h('p', {role:'alert'}, t('failed')),
          choice ? h('div', {className:'hq-expert-list'}, ...choice.workspaces.map(ws =>
            h('button', {key:ws.workspaceId, type:'button', className:'hq-expert-card', disabled:busy,
              onClick:() => select(choice.card, ws.workspaceId)}, ws.title || ws.path))) :
          elements.length ? h('div', {className:'hq-expert-list'}, elements) : h('p', {role:'status'}, t('empty'))))
    }

    function apply(ctx) {
      const pending = new Map()
      ctx.locale.register(ns, dictionaries)
      ctx.effect(() => {
        const style = document.createElement('style')
        style.dataset.pluginCss = ns
        style.textContent = styles
        document.head.appendChild(style)
        return () => { style.remove(); pending.clear() }
      })
      async function prepareSession(prompt, workspaceId) {
        if (!workspaceId) {
          const available = ctx.workspaces.list.getSnapshot().items.filter(ws => ctx.uiWorkspace.isWorkspaceVisible(ws.workspaceId))
          if (available.length > 1) return available
          const workspace = available[0] ?? await ctx.workspaces.initializeDefault()
          if (!workspace) throw new Error('Workspace unavailable')
          workspaceId = workspace.workspaceId
        }
        await ctx.uiWorkspace.openWorkspace(workspaceId, id => pending.set(id, prompt), true)
      }
      for (const name of ['conversation.hero.dock', 'conversation.input.left']) {
        ctx.slots.inject(name, () => ctx.slots.register({
          name, id:ns, locale:ns, inject:sessionId => ({
            prepareSession, pending,
            focusEditor:() => {
              const binding = ctx.sessions.binding(sessionId)
              if (binding) ctx.conversation.input.for(binding.ctx).focus()
            }
          })
        }, Picker))
      }
    }
    return { inject:['slots','locale','workspaces','uiWorkspace','sessions','conversation'], apply }
  }
})
