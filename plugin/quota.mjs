const brands = { openai: 'Codex', xai: 'Grok' }
const timestamp = t => t === null || (Number.isSafeInteger(t) && Math.abs(t) <= 8640000000000000)
const flag = x => x === null || typeof x === 'boolean'

export function snapshot({ accounts }, previous) {
  const ids = new Set()
  const numbers = { openai: [...previous.openai], xai: [...previous.xai] }
  const rows = accounts.map(a => {
    const w = a.weekly
    if (typeof a.id !== 'string' || !a.id || ids.has(a.id) || !Object.hasOwn(brands, a.provider)
        || typeof a.name !== 'string' || !(a.email == null || typeof a.email === 'string')
        || !(a.plan == null || typeof a.plan === 'string')
        || typeof a.enabled !== 'boolean' || typeof a.credentialState !== 'string'
        || !flag(a.limitReached) || (w !== null && (!timestamp(w.resetAtMs)
          || !timestamp(w.observedAtMs) || !(w.usedPercent === null || Number.isFinite(w.usedPercent))))) {
      throw new Error('Invalid account')
    }
    ids.add(a.id)
    const group = numbers[a.provider]
    if (!group.includes(a.id)) group.push(a.id)
    return { ...a, number: group.indexOf(a.id) + 1 }
  })
  rows.sort((a,b) => a.provider === b.provider ? a.number - b.number : a.provider === 'openai' ? -1 : 1)
  return { rows, numbers }
}

function local(ms) {
  const d = new Date(ms)
  const pad = n => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + pad(d.getMonth()+1) + '-' + pad(d.getDate()) + ' ' +
    [d.getHours(), d.getMinutes(), d.getSeconds()].map(pad).join(':')
}

function remaining(used) {
  if (used == null || used < 0) return '—'
  const pct = Math.max(0, 100-used)
  if (pct > 0 && pct < 1) return '<1%'
  return Math.floor(pct) + '%'
}

function countdown(ms) {
  if (ms >= 86400000) return Math.floor(ms/86400000) + '天'
  if (ms >= 3600000) return Math.floor(ms/3600000) + '小时'
  return Math.ceil(ms/60000) + '分'
}

const clean = s => s.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()
const label = s => clean(s).slice(0, 42)

const modes = { default: '跟随客户端', disabled: '禁用加速', enabled: 'Fast', ultrafast: 'Ultrafast' }

export function groupSnapshot({ groups }) {
  const ids = new Set()
  const rows = groups.map(({ id, name, enabled, fastMode }) => {
    if (typeof id !== 'string' || !id || ids.has(id) || typeof name !== 'string' ||
        typeof enabled !== 'boolean' || typeof fastMode !== 'string' || !Object.hasOwn(modes, fastMode)) {
      throw new Error('Invalid group')
    }
    ids.add(id)
    return { name: clean(name) || '未命名分组', enabled, mode: modes[fastMode] }
  })
  const active = rows.filter(g => g.enabled)
  let summary
  if (!active.length) summary = rows.length ? 'Fast 无启用组' : 'Fast 无分组'
  else if (active.length === 1) {
    const { name, mode } = active[0]
    const short = [...name].length > 10 ? [...name].slice(0,10).join('') + '…' : name
    summary = short + ' ' + mode
  } else {
    const forced = groups.filter(g => g.enabled && (g.fastMode === 'enabled' || g.fastMode === 'ultrafast'))
    summary = forced.length + '/' + active.length + ' 组强制加速'
  }
  const detail = rows.map(g => g.name + ' · ' + g.mode + (g.enabled ? '' : '（组已停用）')).join(' │ ')
  return { rows, summary, detail }
}

function accountLabel(account) {
  const name = clean(account.name) || clean(account.email ?? '')
  if (name) return name.length > 80 ? name.slice(0, 79) + '…' : name
  const id = clean(account.id)
  const suffix = id.length > 6 ? ' · ID …' + id.slice(-6) : ''
  return brands[account.provider] + ' #' + account.number + '（未命名）' + suffix
}

export function items(rows, now, error = '') {
  return rows.slice(0,5).map((a,i) => {
    const reset = a.weekly?.resetAtMs
    const pending = reset != null && reset <= now
    const time = reset == null ? '—' : pending ? '待更新' : countdown(reset-now)
    const pct = pending ? '—' : remaining(a.weekly?.usedPercent)
    const brand = brands[a.provider]
    const name = accountLabel(a)
    const plan = label(a.plan || '') || '未知'
    const resetTime = reset == null ? '未知' : local(reset)
    const low = !pending && a.weekly?.usedPercent > 85
    const state = [a.enabled ? '已启用' : '已停用']
    if (a.credentialState !== 'ready') state.push('凭据 ' + (label(a.credentialState) || '未知'))
    if (a.limitReached) state.push('账号已触顶')
    // The native tooltip collapses line breaks. Keep each field visually separate.
    const tooltip = [
      error && '过期 · ' + error,
      name + ' · ' + (a.plan ? plan : '套餐未知'),
      state.join(' · '),
      (pending ? '上次重置点 ' : '重置 ') + resetTime.replace(' ', '\u00a0'),
      rows.length > 5 && '仅显示前五个账号'
    ].filter(Boolean).join(' │ ')
    return {
      brand,
      text: '#' + a.number + ' ' + pct + ' ' + time +
        (i === 4 && rows.length > 5 ? ' +' + (rows.length-5) : ''),
      tooltip: tooltip.slice(0,256),
      tone: error || pending ? 'warning' : pct === '0%' ? 'danger' : low ? 'warning' : 'neutral'
    }
  })
}
