const orgViews = new WeakMap()

function orgContextMenu(board, opt) {
  let menu = null
  let point = { x: 0, y: 0 }
  const close = () => {
    menu?.remove()
    menu = null
  }
  function place(el) {
    const x = Math.max(6, Math.min(point.x, board.clientWidth - el.offsetWidth - 6))
    const y = Math.max(6, Math.min(point.y, board.clientHeight - el.offsetHeight - 6))
    el.style.left = x + "px"
    el.style.top = y + "px"
  }
  function render(items, parentItems) {
    const el = document.createElement("div")
    el.className = "org-menu"
    el.setAttribute("role", "menu")
    if (parentItems) {
      const back = document.createElement("button")
      back.type = "button"
      back.className = "org-menu-item org-menu-back"
      back.innerHTML = "<span>← 返回</span>"
      back.addEventListener("click", (ev) => {
        ev.preventDefault()
        render(parentItems)
      })
      el.append(back)
    }
    for (const item of items) {
      if (!item) continue
      const btn = document.createElement("button")
      btn.type = "button"
      btn.className = "org-menu-item" + (item.danger ? " danger" : "")
      btn.disabled = !!item.disabled
      btn.innerHTML =
        (item.icon ? icon(item.icon, 14) : "") +
        `<span>${esc(item.label)}</span>` +
        (item.children ? '<i aria-hidden="true">›</i>' : "")
      btn.addEventListener("click", (ev) => {
        ev.preventDefault()
        ev.stopPropagation()
        if (item.children) {
          render(item.children, items)
          return
        }
        close()
        item.run?.()
      })
      el.append(btn)
    }
    if (!el.children.length) return
    if (menu) menu.replaceWith(el)
    else board.append(el)
    menu = el
    place(el)
  }
  function open(e, items) {
    e.preventDefault()
    e.stopPropagation()
    const rect = board.getBoundingClientRect()
    point = { x: e.clientX - rect.left, y: e.clientY - rect.top }
    if (menu) {
      menu.remove()
      menu = null
    }
    render(items)
  }
  window.addEventListener(
    "pointerdown",
    (e) => {
      if (menu && !menu.contains(e.target)) close()
    },
    { capture: true, signal: opt.signal },
  )
  board.addEventListener(
    "wheel",
    (e) => {
      if (menu && !menu.contains(e.target)) close()
    },
    { capture: true, passive: true, signal: opt.signal },
  )
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" && menu) {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    },
    opt,
  )
  board.addEventListener("contextmenu", (e) => {
    if (e.target.closest?.(".org-menu")) e.stopPropagation()
  }, opt)
  return { open, close }
}

function mountOrg(host, spec, selected, onSelect, onMove, onAdd, actions = {}) {
  const { roles, sessions, profiles } = spec
  const cleanup = new AbortController()
  const opt = { signal: cleanup.signal }
  host.innerHTML = '<div class="org-board"></div>'
  const board = host.firstElementChild
  const ctx = orgContextMenu(board, opt)
  const canPaste = () => !!(actions.canPaste?.() && actions.onPaste)
  if (!roles.length) {
    orgViews.delete(spec)
    board.innerHTML = `<div class="org-empty">
      <svg width="164" height="102" viewBox="0 0 164 102" fill="none" aria-hidden="true">
        <path d="M82 30v12q0 6-6 6H34q-6 0-6 6v17m54-40v11q0 6 6 6h42q6 0 6 6v17M82 44v29" stroke="#76ad99" stroke-width="1.6"/>
        <rect x="57" y="2" width="50" height="31" rx="9" fill="#16674f"/>
        <circle cx="70" cy="17" r="5" fill="#b0eed3"/>
        <path d="M81 14h16m-16 6h10" stroke="#d6f3e7" stroke-width="2.5" stroke-linecap="round"/>
        ${[6, 60, 114].map((x) => `<rect x="${x}" y="66" width="44" height="28" rx="8" fill="#fff" stroke="#93bfae" stroke-width="1.6" stroke-dasharray="4 3"/><path d="M${x + 22} 75v10m-5-5h10" stroke="#66a68e" stroke-width="2" stroke-linecap="round"/>`).join("")}
      </svg>
      <strong>从一个岗位开始</strong>
      <p>先设计团队的分工与层级，随时可以再绑定会话。在空白处右键也可以创建岗位。</p>
      <button type="button">${icon("plus", 17)} 添加首个岗位</button>
    </div>`
    board.querySelector("button").addEventListener("click", () => onAdd(null), opt)
    board.addEventListener(
      "contextmenu",
      (e) => {
        if (e.target.closest?.(".org-menu")) {
          e.preventDefault()
          return
        }
        ctx.open(e, [
          { label: "创建首个岗位", icon: "plus", run: () => onAdd(null) },
          ...(canPaste() ? [{ label: "粘贴岗位", icon: "copy", run: () => actions.onPaste(null) }] : []),
        ])
      },
      opt,
    )
    return () => {
    release()
    cleanup.abort()
  }
  }

  const cardW = 212,
    cardH = 112,
    gapX = 28,
    gapY = 74
  const nodes = new Map(roles.map((role) => [role.id, { role, children: [], seats: [] }]))
  const models = new Map(profiles.map((p) => [p.id, p]))
  for (const seat of sessions) nodes.get(seat.role)?.seats.push(seat)

  function inBranch(child, ancestor) {
    const seen = new Set()
    let node = child
    while (node) {
      if (node === ancestor || seen.has(node)) return true
      seen.add(node)
      node = nodes.get(node.role.parent)
    }
    return false
  }
  const roots = []
  for (const node of nodes.values()) {
    const parent = nodes.get(node.role.parent)
    if (parent && !inBranch(parent, node)) parent.children.push(node)
    else roots.push(node)
  }

  let cursor = 0,
    levels = 0,
    vacant = 0
  function place(node, depth) {
    node.depth = depth
    levels = Math.max(levels, depth + 1)
    node.y = depth * (cardH + gapY)
    if (!node.seats.length) vacant++
    if (node.children.length >= 5 && node.children.every((child) => !child.children.length)) {
      const cols = Math.ceil(Math.sqrt(node.children.length * 1.2))
      const lane = cardW + gapX + 16
      const start = cursor + 20
      node.x = start + ((cols - 1) * lane) / 2
      node.children.forEach((child, i) => {
        child.x = start + (i % cols) * lane
        child.y = node.y + cardH + gapY + Math.floor(i / cols) * (cardH + 38)
        child.depth = depth + 1
        child.packed = true
        if (!child.seats.length) vacant++
      })
      levels = Math.max(levels, depth + 2)
      cursor = start + cols * lane - 16
    } else if (node.children.length) {
      node.children.forEach((child) => place(child, depth + 1))
      node.x = (node.children[0].x + node.children.at(-1).x) / 2
    } else {
      node.x = cursor
      cursor += cardW + gapX
    }
  }
  roots.forEach((root) => place(root, 0))
  const width = cursor - gapX
  const chart = [...nodes.values()]
  const height = Math.max(...chart.map((n) => n.y)) + cardH + 14
  const wires = chart.flatMap((n) =>
    n.children.map((c) => {
      const x = n.x + cardW / 2,
        y = n.y + cardH
      const end = c.x + cardW / 2
      const mid = y + gapY / 2
      const xRail = c.x - 19,
        xSign = Math.sign(xRail - x)
      const bend = Math.min(12, Math.abs(xRail - x) / 2)
      const path = c.packed
        ? `M${x},${y} V${mid - bend} q0,${bend} ${xSign * bend},${bend} H${xRail - xSign * bend} q${xSign * bend},0 ${xSign * bend},${bend} V${c.y + cardH / 2 - 12} q0,12 12,12 h7`
        : `M${x},${y} C${x},${y + gapY * 0.78} ${end},${c.y - gapY * 0.78} ${end},${c.y}`
      return `<path d="${path}" class="${c.role.id === selected ? "org-accent" : ""}"/>`
    }),
  )
  board.innerHTML = `<div class="org-plane">
    <svg class="org-wires" width="${width}" height="${height}" aria-hidden="true">${wires.sort((a, b) => Number(a.includes("org-accent")) - Number(b.includes("org-accent"))).join("")}</svg>
  </div>
  <div class="org-info"><span>${levels} 层</span><i></i><span>${roles.length} 个岗位</span>${vacant ? `<i></i><span class="org-vacancies">${vacant} 个空岗</span>` : ""}</div>
  <div class="org-drop" hidden>${icon("up", 16)} 放在这里设为顶层岗位</div>
  <div class="org-ghost" hidden></div>
  <div class="org-tip">拖动岗位更换上级 · 拖动空白处平移 · 右键打开菜单</div>
  <div class="org-controls">
    <button type="button" title="缩小" aria-label="缩小">−</button>
    <button type="button" title="恢复原始大小" aria-label="恢复原始大小"></button>
    <button type="button" title="放大" aria-label="放大">${icon("plus", 16)}</button>
    <i></i>
    <button type="button" title="适配画布" aria-label="适配画布"><svg width="16" height="16" viewBox="0 0 20 20" stroke="currentColor" fill="none" stroke-width="1.75" stroke-linecap="round"><path d="M2 7V3h5m6 0h5v4m0 6v4h-5m-6 0H2v-4"/></svg></button>
  </div>`
  const plane = board.querySelector(".org-plane")
  const drop = board.querySelector(".org-drop")
  const ghost = board.querySelector(".org-ghost")
  const [minus, percentage, plus, fitButton] = board.querySelectorAll(".org-controls button")
  const cards = new Map()
  for (const n of chart) {
    const { role, seats } = n
    const seated = seats.map((seat) => ({ seat, profile: models.get(seat.profile) })).find((x) => x.profile?.runtime)
    const profile = seated?.profile
    const runtime = profile?.runtime
    const app = runtime ? tool(runtime)?.name || runtime : ""
    const primary = profile ? profile.model || "默认模型" : seats.length ? "待配置模型" : "可绑定会话"
    const title = role.name.trim() || "未命名岗位"
    const detail = profile
      ? [
          app,
          profile.model ? modelLabel(profile.runtime, profile.model, actions.isLogin?.(seated.seat.id)) : primary,
          profile.effort,
        ]
          .filter(Boolean)
          .join(" · ")
      : primary
    const shortName = profile?.model?.split("/").at(-1)
    const caption = shortName
      ? [shortName.replace(/^deepseek-v/, "DS v").replace(/-free$/, ""), profile.effort].filter(Boolean).join(" · ")
      : app
        ? app + " · " + (profile.effort || primary)
        : primary
    const count = seats.length ? seats.length + " 会话" : "空岗"
    const wrap = document.createElement("div")
    wrap.className = "org-node" + (n.depth === 0 ? " org-root" : "") + (seats.length ? "" : " org-open")
    wrap.style.left = n.x + "px"
    wrap.style.top = n.y + "px"
    wrap.innerHTML = `<button type="button" class="org-card" data-org-id="${esc(role.id)}" aria-pressed="${role.id === selected}" title="${esc(title + " · " + detail)}">
      <span class="org-row"><span class="org-dept">${spec.steps.some((s) => s.kind === "plan" && s.roles.includes(role.id)) ? icon("crown", 13) + " 主策 · " : ""}${esc(role.department || (n.depth ? "第 " + (n.depth + 1) + " 层" : "顶层岗位"))}</span>
      <span class="org-count">${icon("users", 13)}${count}</span></span>
      <strong>${esc(title)}</strong>
      <span class="org-model">${profile ? av(runtime) : icon("sliders", 15)}<span>${esc(caption)}</span></span>
    </button>
    <button type="button" class="org-add" title="添加下属岗位" aria-label="在${esc(title)}下添加岗位">${icon("plus", 14)}</button>`
    n.el = wrap.querySelector(".org-card")
    cards.set(n.el, n)
    n.el.addEventListener("click", () => onSelect(role.id), opt)
    wrap.querySelector(".org-add").addEventListener("click", () => onAdd(role.id), opt)
    plane.append(wrap)
  }

  function nodeMenu(node) {
    const id = node.role.id
    const items = []
    if (actions.onEdit) items.push({ label: "编辑岗位", icon: "pen", run: () => actions.onEdit(id) })
    items.push({ label: "添加下属岗位", icon: "plus", run: () => onAdd(id) })
    if (canPaste()) items.push({ label: "粘贴为下属岗位", icon: "copy", run: () => actions.onPaste(id) })
    const parents = []
    if (node.role.parent) parents.push({ label: "设为顶层岗位", run: () => onMove(id, null) })
    for (const other of nodes.values()) {
      if (other === node || other.role.id === node.role.parent || inBranch(other, node)) continue
      parents.push({ label: "上级：" + (other.role.name.trim() || "未命名岗位"), run: () => onMove(id, other.role.id) })
    }
    if (parents.length) items.push({ label: "移动到…", icon: "up", children: parents })
    if (actions.onCopy) items.push({ label: "复制岗位", icon: "copy", run: () => actions.onCopy(id) })
    if (actions.onCut) items.push({ label: "剪切岗位", icon: "cut", run: () => actions.onCut(id) })
    if (actions.onDelete) items.push({ label: "删除岗位", icon: "trash", danger: true, run: () => actions.onDelete(id) })
    return items
  }
  function blankMenu() {
    const items = [{ label: "新建顶层岗位", icon: "plus", run: () => onAdd(null) }]
    if (canPaste()) items.push({ label: "粘贴岗位", icon: "copy", run: () => actions.onPaste(null) })
    items.push({ label: "适配画布", icon: "box", run: () => fit() })
    return items
  }
  board.addEventListener(
    "contextmenu",
    (e) => {
      if (e.target.closest?.(".org-menu")) {
        e.preventDefault()
        return
      }
      const button = e.target.closest?.(".org-card")
      const node = button ? cards.get(button) : null
      ctx.open(e, node ? nodeMenu(node) : blankMenu())
    },
    opt,
  )

  const signature = JSON.stringify(roles.map(({ id, parent }) => [id, parent]))
  const prev = orgViews.get(spec)
  let view = prev?.signature === signature ? prev : { signature, fit: true, scale: 1, x: 0, y: 0 }
  orgViews.set(spec, view)

  function paint() {
    plane.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.scale})`
    board.style.backgroundPosition = `${view.x}px ${view.y}px`
    percentage.textContent = Math.round(view.scale * 100) + "%"
  }
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v))
  function fit() {
    const w = board.clientWidth,
      h = board.clientHeight
    if (!w || !h) return
    const k = clamp(Math.min((w - 42) / width, (h - 120) / height), 0.035, 1.08)
    Object.assign(view, { scale: k, x: (w - width * k) / 2, y: (h - height * k) / 2 - 3, fit: true })
    paint()
  }
  function zoom(k, x = board.clientWidth / 2, y = board.clientHeight / 2) {
    const next = clamp(k, 0.035, 2)
    view.x = x + ((view.x - x) * next) / view.scale
    view.y = y + ((view.y - y) * next) / view.scale
    view.scale = next
    view.fit = false
    paint()
  }
  minus.addEventListener("click", () => zoom(view.scale / 1.22), opt)
  percentage.addEventListener("click", () => zoom(1), opt)
  plus.addEventListener("click", () => zoom(view.scale * 1.22), opt)
  fitButton.addEventListener("click", fit, opt)
  board.addEventListener(
    "wheel",
    (e) => {
      if (e.target.closest?.(".org-menu")) return
      e.preventDefault()
      const rect = board.getBoundingClientRect()
      zoom(view.scale * Math.exp(-clamp(e.deltaY, -160, 160) * 0.0018), e.clientX - rect.left, e.clientY - rect.top)
    },
    { passive: false, signal: cleanup.signal },
  )
  const observer = new ResizeObserver(() => {
    if (view.fit) fit()
  })
  observer.observe(board)
  if (view.fit) fit()
  else paint()

  let drag = null
  function release() {
    if (!drag) return
    const { source, target, id } = drag
    drag = null
    if (board.hasPointerCapture(id)) board.releasePointerCapture(id)
    board.classList.remove("org-drag", "org-pan")
    source?.el.classList.remove("org-source")
    target?.classList.remove("org-over", "org-invalid")
    ghost.hidden = drop.hidden = true
  }
  board.addEventListener(
    "pointerdown",
    (e) => {
      if (drag || e.button !== 0 || !e.isPrimary) return
      const button = e.target.closest("button")
      const source = cards.get(button)
      if (button && !source) return
      drag = { source, id: e.pointerId, x: e.clientX, y: e.clientY, sx: view.x, sy: view.y, moved: false }
    },
    opt,
  )
  board.addEventListener(
    "pointermove",
    (e) => {
      if (!drag || drag.id !== e.pointerId) return
      const dx = e.clientX - drag.x,
        dy = e.clientY - drag.y
      if (!drag.moved) {
        if (Math.abs(dx) + Math.abs(dy) < 5) return
        drag.moved = true
        board.setPointerCapture(e.pointerId)
        if (drag.source) {
          board.classList.add("org-drag")
          drag.source.el.classList.add("org-source")
          drop.hidden = ghost.hidden = false
          ghost.textContent = drag.source.role.name
        } else board.classList.add("org-pan")
      }
      if (!drag.source) {
        view.fit = false
        view.x = drag.sx + dx
        view.y = drag.sy + dy
        paint()
        return
      }
      const rect = board.getBoundingClientRect()
      ghost.style.left = clamp(e.clientX - rect.left + 13, 0, rect.width - ghost.offsetWidth) + "px"
      ghost.style.top = clamp(e.clientY - rect.top + 14, 0, rect.height - ghost.offsetHeight) + "px"
      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest(".org-card,.org-drop")
      if (target === drag.target) return
      drag.target?.classList.remove("org-over", "org-invalid")
      drag.target = target === drop || cards.has(target) ? target : null
      drag.invalid = inBranch(cards.get(drag.target), drag.source)
      drag.target?.classList.add(drag.invalid ? "org-invalid" : "org-over")
    },
    opt,
  )
  window.addEventListener(
    "pointerup",
    (e) => {
      if (!drag || drag.id !== e.pointerId) return
      const { source, target, invalid } = drag
      release()
      if (!target || !source) return
      if (invalid) return toast("不能向自己或自己的下属汇报")
      const parent = cards.get(target)?.role.id ?? null
      if (parent !== source.role.parent) onMove(source.role.id, parent)
    },
    opt,
  )
  board.addEventListener(
    "pointerleave",
    () => {
      if (drag && !drag.moved) release()
    },
    opt,
  )
  board.addEventListener("pointercancel", release, opt)
  board.addEventListener(
    "lostpointercapture",
    (e) => {
      if (e.target === board) release()
    },
    opt,
  )
  window.addEventListener("blur", release, opt)
  board.addEventListener(
    "focusin",
    (e) => {
      if (drag || !e.target.matches(":focus-visible")) return
      const card = e.target.closest(".org-node")?.querySelector(".org-card")
      if (!card) return
      const n = cards.get(card)
      const x = view.x + n.x * view.scale,
        y = view.y + n.y * view.scale
      if (
        x < 5 ||
        y < 45 ||
        x + cardW * view.scale > board.clientWidth - 5 ||
        y + cardH * view.scale > board.clientHeight - 55
      ) {
        view.fit = false
        view.x = board.clientWidth / 2 - (n.x + cardW / 2) * view.scale
        view.y = board.clientHeight / 2 - (n.y + cardH / 2) * view.scale
        paint()
      }
    },
    opt,
  )
  return () => {
    release()
    observer.disconnect()
    cleanup.abort()
  }
}
