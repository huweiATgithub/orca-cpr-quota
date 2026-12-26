import { randomUUID } from 'node:crypto'
import { items, snapshot } from './quota.mjs'

const key = 'weekly-v1'
const unavailable = '系统密钥保护不可用'
const unauthorized = '401 请检查插件专用只读令牌'

function connection({ address, token }) {
  const u = new URL(address)
  if (u.protocol !== 'https:' || u.username || u.password || u.href !== u.origin + '/' ||
      typeof token !== 'string' || !/^[!-~]+$/.test(token)) throw new Error('Invalid configuration')
  return { address: u.origin, token }
}

export default function activate(orca) {
  let current
  let writing = Promise.resolve()

  function display(message, entries = [], error = '') {
    const title = entries.length ? '周额度剩余' + (error ? ' · 过期' : '') : 'CPR · ' + message
    const visible = [{
      text: title, tooltip: entries.length ? error || title : title + ' · 命令面板 → CPR 连接设置', tone: error ? 'warning' : 'neutral'
    }]
    for (const [i, entry] of entries.entries()) {
      const { brand, text, tooltip, tone } = entry
      if (brand !== entries[i-1]?.brand) {
        visible.push({ text: brand, tooltip: brand + ' · 周额度剩余', tone: 'accent' })
      }
      visible.push({ text, tooltip, tone })
    }
    writing = writing.then(() => Promise.all(Array.from({length:8}, (_,i) =>
      orca.host.call('statusBar.update', {
        id: i ? 'q'+i : 'title', visible: !!visible[i],
        ...(visible[i] ?? { text: '', tooltip: '' })
      })
    ))).catch(() => {})
    return writing
  }

  function stop(message) {
    const old = current
    current = undefined
    if (old) {
      clearTimeout(old.timer)
      clearInterval(old.clock)
      old.controller.abort()
    }
    return display(message)
  }

  function draw(s) {
    display(s.error || (s.rows ? '暂无账号' : '更新中'), items(s.rows ?? [], Date.now(), s.error), s.error)
  }

  async function refresh(s) {
    const signal = AbortSignal.any([s.controller.signal, AbortSignal.timeout(15000)])
    try {
      const response = await fetch(s.address + '/v1/accounts/weekly-quota', {
        headers: { Authorization: 'Bearer ' + s.token },
        credentials: 'omit', redirect: 'error', signal
      })
      if (s !== current) return
      if (response.status === 401) {
        await stop(unauthorized)
        return
      }
      if (response.status !== 200) throw new Error('HTTP')
      const next = snapshot(await response.json(), s.numbers)
      if (s !== current) return
      if (JSON.stringify(next.numbers) !== JSON.stringify(s.numbers)) {
        await orca.storage.set('numbers', { scope: s.scope, ...next.numbers })
      }
      Object.assign(s, next, { failures: 0, error: '' })
    } catch {
      s.failures++
      s.error = signal.aborted ? '请求超时' : '刷新失败'
    }
    if (s !== current) return
    draw(s)
    s.timer = setTimeout(() => refresh(s), 300000 * 2 ** Math.min(3, s.failures))
  }

  async function start(config) {
    await stop('更新中')
    const stored = await orca.storage.get('numbers')
    const numbers = stored && stored.scope === config.scope ?
      { openai: stored.openai, xai: stored.xai } : { openai: [], xai: [] }
    const s = current = { ...config, numbers, controller: new AbortController(), failures: 0 }
    s.clock = setInterval(() => draw(s), 60000)
    void refresh(s)
  }

  async function protectedStore() {
    const protection = await orca.host.call('secrets.protection')
    if (protection.status !== 'os-keyring') throw new Error('Unavailable')
  }

  let address = ''
  async function init() {
    await protectedStore()
    const saved = await orca.secrets.get(key)
    if (!saved) return stop('请配置')
    const config = JSON.parse(saved)
    const parsed = connection(config)
    address = parsed.address
    await start({ ...parsed, scope: config.scope })
  }

  // Serialize startup and edits across all open panels. Keep address and token atomic.
  let queue = init().catch(() => stop('密钥保护或存储不可用'))
  orca.panels.handle('quota.settings', async () => {
    await queue
    try {
      await protectedStore()
      return { address, message: address ? '已配置，令牌不回显' : '尚未配置' }
    } catch {
      return { address: '', message: unavailable }
    }
  })
  orca.panels.handle('quota.save', input => {
    queue = queue.then(async () => {
      let config
      try {
        config = connection(input)
      } catch {
        return { message: '请输入 HTTPS 根地址和无空格的专用令牌' }
      }
      await protectedStore()
      const saved = await orca.secrets.get(key)
      const old = saved && JSON.parse(saved)
      const same = old?.address === config.address && old.token === config.token
      config.scope = same ? old.scope : randomUUID()
      await stop('正在配置')
      await orca.secrets.set(key, JSON.stringify(config))
      address = config.address
      if (!same) await orca.storage.delete('numbers')
      await start(config)
      return { message: '已保存，请在状态栏查看连接结果' }
    }).catch(async () => {
      await stop('密钥保护或存储不可用')
      return { message: '密钥保护或存储不可用，已停止刷新' }
    })
    return queue
  })
}
