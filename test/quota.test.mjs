import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setImmediate as flush } from 'node:timers/promises'
import { fixture, groups } from './fixture.mjs'
import { groupSnapshot, items, snapshot } from '../plugin/quota.mjs'
import activate from '../plugin/worker.mjs'

const now = Date.parse('2026-12-26T15:00:00Z')
const empty = { openai: [], xai: [] }
const config = () => ({ address:'https://example.invalid', token:randomUUID() })

test('five independent items, local tooltip, stable through reorder and absence', () => {
  const data = fixture(now)
  const first = snapshot(data, empty)
  const view = items(first.rows, now)
  assert.deepEqual(view.map(v => v.text), [
    '#1 82% 5天','#2 46% 2天','#3 12% 3小时','#1 68% 4天','#2 0% 45分'
  ])
  assert.deepEqual(view.map(v => v.tone), ['neutral','neutral','warning','neutral','danger'])
  view.forEach(({tooltip},i) => {
    assert.ok(tooltip.includes(data.accounts[i].name))
    assert.match(tooltip,/已启用/)
    assert.doesNotMatch(tooltip,/凭据|凭证|ready/)
    assert.match(tooltip,/│ 重置 \d{4}-\d\d-\d\d\s\d\d:\d\d:\d\d/)
    assert.doesNotMatch(tooltip,/可用|小时|45分|到期|限流|Codex #|Grok #|账号未触顶|\n/)
  })
  data.accounts.reverse()
  assert.deepEqual(snapshot(data,first.numbers),first)
  data.accounts.pop()
  assert.equal(snapshot(data,first.numbers).rows[0].number,2)
})

test('null window and independent nulls, zero, reset without new observation', () => {
  const data = fixture(now)
  data.accounts[0].weekly = null
  data.accounts[1].weekly.usedPercent = null
  data.accounts[2].weekly.resetAtMs = null
  data.accounts[3].weekly.observedAtMs = null
  data.accounts[3].plan = null
  data.accounts[3].limitReached = null
  const {rows} = snapshot(data, empty)
  assert.deepEqual(items(rows,now).map(v => v.text),[
    '#1 — —','#2 — 2天','#3 12% —','#1 68% 4天','#2 0% 45分'
  ])
  assert.equal(items(rows,now+45*60000)[4].text,'#2 — 待更新')
  assert.throws(()=>snapshot({accounts:[rows[0],rows[0]]},empty))
})

function host(t, saved, protection = 'os-keyring') {
  t.mock.timers.enable({apis:['Date','setInterval','setTimeout'], now})
  const handlers = {}, bar = {}, calls = [], groupCalls = [], posts = [], store = {}
  let secret = saved && JSON.stringify({ ...saved, scope: randomUUID() })
  let reply = () => Response.json(fixture(Date.now()))
  let groupReply = () => Response.json(groups())
  t.mock.method(globalThis,'fetch',async (url,options) => {
    if (url.endsWith('/v1/account-groups/fast-mode')) {
      groupCalls.push({url,options})
      return groupReply(options)
    }
    calls.push({url,options})
    return reply(options)
  })
  t.mock.method(AbortSignal,'timeout',ms => {
    const c = new AbortController()
    setTimeout(()=>c.abort(),ms)
    return c.signal
  })
  activate({
    panels:{handle:(k,f)=>handlers[k]=f,post:(name,data)=>posts.push({name,data})},
    host:{call:async (method,p)=>{
      if(method==='secrets.protection') return {status:protection}
      assert.equal(method,'statusBar.update')
      bar[p.id]=p
    }},
    secrets:{get:async ()=>secret, set:async (_,v)=>{secret=v}},
    storage:{get:async k=>store[k],set:async (k,v)=>{store[k]=v},delete:async k=>{delete store[k]}}
  })
  return {calls,groupCalls,posts,bar,store,handlers,reply:f=>{reply=f},groupReply:f=>{groupReply=f},
    tick:async ms=>{t.mock.timers.tick(ms);await flush()}}
}

test('one worker, three panel contexts, five-minute quota and one-minute group polls', async t=>{
  const c = config()
  const h = host(t,c)
  h.reply(()=>{
    const data = fixture(now)
    data.accounts[0].weekly.resetAtMs = now+60000
    return Response.json(data)
  })
  await flush()
  assert.deepEqual(['title','q1','q2','q3','q4','q5','q6','q7'].map(id=>h.bar[id].text),
    ['example.invalid · 2/3 组强制加速','Codex','#1 82% 1分','#2 46% 2天','#3 12% 3小时','Grok','#1 68% 4天','#2 0% 45分'])
  for(const workspace of ['a','b','c','a']) {
    const settings = await h.handlers['quota.settings']({}, {workspace})
    assert.equal(settings.address,c.address)
    assert.ok(!JSON.stringify(h.bar).includes(c.token))
    assert.ok(!JSON.stringify(settings).includes(c.token))
    await h.tick(60000)
    assert.match(h.bar.q2.text,/待更新/)
    assert.match(h.bar.q7.tooltip,/团队备用/)
  }
  assert.equal(h.calls.length,1)
  const {url,options} = h.calls[0]
  assert.equal(url,c.address+'/v1/accounts/weekly-quota')
  assert.equal(options.headers.Authorization,'Bearer '+c.token)
  assert.equal(options.redirect,'error')
  assert.equal(options.credentials,'omit')
  await h.tick(60000)
  assert.equal(h.calls.length,2)
  assert.equal(h.groupCalls.length,6)
  for (const {url,options} of h.groupCalls) {
    assert.equal(url,c.address+'/v1/account-groups/fast-mode')
    assert.equal(options.method ?? 'GET','GET')
    assert.equal(options.headers.Authorization,'Bearer '+c.token)
    assert.equal(options.redirect,'error')
    assert.equal(options.credentials,'omit')
  }
  assert.ok(!JSON.stringify(h.store).includes(c.token))
})

test('401 clears snapshot, no fallback or retry until explicit save',async t=>{
  const h=host(t,config())
  await flush()
  h.reply(()=>new Response(null,{status:401}))
  await h.tick(300000)
  assert.match(h.bar.title.text,/401.*专用只读令牌/)
  assert.equal(h.bar.q2.visible,false)
  await h.tick(3600000)
  assert.equal(h.calls.length,2)
  h.reply(()=>Response.json({accounts:[]}))
  await h.handlers['quota.save'](config())
  await flush()
  assert.match(h.bar.title.text,/暂无账号/)
})

test('15s timeout, stale snapshot, exponential backoff and recovery',async t=>{
  const h=host(t,config())
  await flush()
  h.reply(({signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason))))
  await h.tick(300000)
  await h.tick(15000)
  assert.equal(h.bar.title.text,'example.invalid · 额度过期 · 2/3 组强制加速')
  assert.match(h.bar.q2.text,/82%/)
  assert.match(h.bar.q2.tooltip,/超时/)
  h.reply(()=>{throw Error('offline')})
  await h.tick(599999)
  assert.equal(h.calls.length,2)
  await h.tick(1)
  assert.match(h.bar.q2.tooltip,/刷新失败/)
  h.reply(()=>Response.json(fixture(Date.now())))
  await h.tick(1199999)
  assert.equal(h.calls.length,3)
  await h.tick(1)
  assert.doesNotMatch(h.bar.title.text,/过期/)
  await h.tick(300000)
  assert.equal(h.calls.length,5)
})

test('identity and origin changes discard late snapshots and numbering',async t=>{
  const h=host(t)
  await flush()
  assert.equal(h.bar.title.text,'CPR · 请配置')
  const c=config()
  for(const address of ['http://example.invalid','https://user@example.invalid','https://example.invalid/a']) {
    await h.handlers['quota.save']({...c,address})
  }
  assert.equal(h.calls.length,0)
  await h.handlers['quota.save'](c)
  await flush()
  let finish
  h.reply(()=>new Promise(resolve=>{finish=resolve}))
  await h.tick(300000)
  h.reply(()=>Response.json({accounts:[]}))
  await h.handlers['quota.save'](config())
  finish(Response.json(fixture(now)))
  await flush()
  assert.equal(h.bar.q7.visible,false)
  assert.match(h.bar.title.text,/暂无账号/)
  assert.equal(h.store.numbers,undefined)
  await h.handlers['quota.save']({...c,address:'https://second.invalid:8443/'})
  await flush()
  assert.equal(h.bar.title.text,'second.invalid · 暂无账号 · 2/3 组强制加速')
  assert.match(h.calls.at(-1).url,/second.invalid/)
})

test('unavailable protection blocks saving and fetching',async t=>{
  const h=host(t,config(),'unavailable')
  await flush()
  assert.match(h.bar.title.text,/不可用/)
  assert.match((await h.handlers['quota.save'](config())).message,/不可用/)
  assert.equal(h.calls.length,0)
  assert.equal(h.groupCalls.length,0)
})

test('15% threshold, partial remainder, unknown and account-level limit',()=>{
  const data = fixture(now)
  for (const [i,used] of [85,85.1,99.9,null,10].entries()) data.accounts[i].weekly.usedPercent=used
  const view = items(snapshot(data,empty).rows,now)
  assert.deepEqual(view.map(item=>item.tone),['neutral','warning','warning','neutral','neutral'])
  assert.match(view[2].text,/<1%/)
  assert.match(view[4].text,/90%/)
  assert.match(view[4].tooltip,/账号已触顶/)
})

test('single provider hides unused slots, empty snapshot hides all groups',async t=>{
  const h=host(t,config())
  h.reply(()=>Response.json({accounts:fixture(now).accounts.slice(3)}))
  await flush()
  assert.equal(h.bar.q1.text,'Grok')
  assert.equal(h.bar.q4.visible,false)
  assert.equal(h.bar.q7.visible,false)
  h.reply(()=>Response.json({accounts:[]}))
  await h.tick(300000)
  assert.equal(h.bar.q1.visible,false)
  assert.ok(Object.entries(h.bar).every(([id,item]) => item.visible === (id === 'title')))
})

test('empty provider names have stable fallbacks until the next named snapshot', async t=>{
  const h = host(t,config())
  const data = fixture(now)
  for (const [i,a] of data.accounts.slice(0,4).entries()) {
    a.id = 'acct_sample_abcdef'+i
    a.name = ['', '   ', '\u200b', '\t'][i]
  }
  h.reply(()=>Response.json(data))
  await flush()
  for (let i=0;i<3;i++) {
    const tooltip = h.bar['q'+(i+2)].tooltip
    assert.ok(tooltip.startsWith('Codex #'+(i+1)+'（未命名） · ID …bcdef'+i))
    assert.ok(!tooltip.includes('acct_sample'))
  }
  assert.match(h.bar.q6.tooltip,/^Grok #1（未命名）/)
  assert.match(h.bar.q7.tooltip,/^团队备用/)
  data.accounts[0].name = '  主力开发  '
  data.accounts.reverse()
  await h.tick(300000)
  assert.match(h.bar.q2.tooltip,/^主力开发 · /)
  assert.doesNotMatch(h.bar.q2.tooltip,/未命名|ID …/)
})

test('credential problems remain visible',()=>{
  const data = fixture(now)
  data.accounts[0].credentialState = 'expired'
  assert.match(items(snapshot(data,empty).rows,now)[0].tooltip,/凭据 expired/)
})

test('name takes precedence over email, fallback stays out of storage',async t=>{
  const h=host(t,config())
  const data=fixture(now)
  const [named,blank,missing,spaces]=data.accounts
  named.email='private@example.invalid'
  blank.name='  '
  blank.email='  work@example.invalid '
  missing.name=''
  missing.email=null
  spaces.name=''
  spaces.email='  '
  h.reply(()=>Response.json(data))
  await flush()
  assert.match(h.bar.q2.tooltip,/^主力开发/)
  assert.doesNotMatch(h.bar.q2.tooltip,/example.invalid/)
  assert.match(h.bar.q3.tooltip,/^work@example\.invalid · /)
  assert.match(h.bar.q4.tooltip,/未命名/)
  assert.match(h.bar.q6.tooltip,/未命名/)
  assert.doesNotMatch(JSON.stringify(h.store),/example.invalid/)
  assert.doesNotMatch(h.bar.q3.text,/example.invalid/)
  blank.email=42
  assert.throws(()=>snapshot(data,empty))
})

test('long domain leaves room for status and remains visible on hover',async t=>{
  const domain = 'a'.repeat(60)+'.example.invalid'
  const h=host(t,{...config(),address:'https://'+domain+':8443'})
  await flush()
  assert.equal(h.bar.title.text.length,64)
  assert.ok(h.bar.title.text.endsWith('.example.invalid · 2/3 组强制加速'))
  assert.ok(h.bar.title.tooltip.startsWith(domain+' · 周额度剩余'))
  h.reply(()=>new Response(null,{status:401}))
  await h.tick(300000)
  assert.equal(h.bar.title.text.length,64)
  assert.match(h.bar.title.text,/401.*专用只读令牌/)
})

test('read-only mode labels, inactive groups and malformed snapshots',()=>{
  const data = groups()
  const view = groupSnapshot(data)
  assert.deepEqual(view.rows.map(g=>g.mode), ['Fast','跟随客户端','Ultrafast','禁用加速'])
  assert.match(view.detail,/备用组 · 禁用加速（组已停用）/)
  assert.equal(groupSnapshot({groups:[]}).summary,'Fast 无分组')
  const [first,second] = data.groups
  assert.equal(groupSnapshot({groups:[first]}).summary,'开发组 Fast')
  first.enabled = false
  assert.equal(groupSnapshot({groups:[first]}).summary,'Fast 无启用组')
  second.name = '\n评审组\u200b'
  assert.equal(groupSnapshot({groups:[first,second]}).summary,'评审组 跟随客户端')
  assert.throws(()=>groupSnapshot({groups:[first,first]}))
  for (const invalid of [{fastMode:'auto'}, {enabled:'false'}, {id:''}, {name:null}]) {
    assert.throws(()=>groupSnapshot({groups:[{...first,...invalid}]}))
  }
})

test('group refresh reports unknown independently, then recovers with all rows',async t=>{
  const c=config()
  const h=host(t,c)
  await flush()
  assert.match(h.bar.title.tooltip,/评审组 · 跟随客户端/)
  h.groupReply(()=>new Response(null,{status:503}))
  await h.tick(60000)
  assert.match(h.bar.title.text,/Fast 未知/)
  assert.doesNotMatch(h.bar.title.tooltip,/开发组/)
  assert.equal(h.bar.q2.text,'#1 82% 5天')
  assert.equal(h.calls.length,1)
  assert.equal((await h.handlers['quota.groups']()).error,'无法读取分组策略')
  const data = groups()
  data.groups[0].fastMode = 'disabled'
  data.groups.push({ id:'g5', name:'超长分组'.repeat(80), enabled:true, fastMode:'default' })
  h.groupReply(()=>Response.json(data))
  await h.tick(120000)
  assert.match(h.bar.title.text,/1\/4 组强制加速/)
  assert.ok(h.bar.title.tooltip.length<=256)
  assert.match(h.bar.title.tooltip,/CPR 连接设置/)
  const fast = await h.handlers['quota.groups']()
  assert.equal(fast.rows.length,5)
  assert.equal(fast.rows[0].mode,'禁用加速')
  assert.equal(fast.rows[4].name,data.groups[4].name)
  assert.deepEqual(h.posts.at(-1),{name:'quota.groups',data:undefined})
  assert.ok(!JSON.stringify(fast).includes(c.token))
  assert.ok(!JSON.stringify(h.posts).includes(c.token))
  assert.doesNotMatch(JSON.stringify(h.store),/开发组/)
})

test('late groups never cross connections and a 401 stops both routes',async t=>{
  const h=host(t,config())
  await flush()
  const late=Promise.withResolvers()
  h.groupReply(()=>late.promise)
  await h.tick(60000)
  h.groupReply(()=>Response.json({groups:[]}))
  await h.handlers['quota.save']({...config(),address:'https://second.invalid'})
  await flush()
  late.resolve(Response.json(groups()))
  await flush()
  assert.equal(h.bar.title.text,'second.invalid · Fast 无分组')
  assert.deepEqual((await h.handlers['quota.groups']()).rows,[])
  assert.equal((await h.handlers['quota.groups']()).address,'https://second.invalid')
  h.groupReply(()=>new Response(null,{status:401}))
  await h.tick(60000)
  assert.match(h.bar.title.text,/401/)
  assert.equal(h.bar.q2.visible,false)
  assert.equal(await h.handlers['quota.groups'](),null)
  const count = h.calls.length + h.groupCalls.length
  await h.tick(3600000)
  assert.equal(h.calls.length+h.groupCalls.length,count)
})
