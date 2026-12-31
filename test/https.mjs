// Run with Node 24 and OpenSSL. Trust the ephemeral certificate in this process only.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:https'
import { setDefaultCACertificates } from 'node:tls'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import activate from '../plugin/worker.mjs'
import { fixture, groups } from './fixture.mjs'

function certificate() {
  const dir = mkdtempSync(join(tmpdir(), 'cpr-test-'))
  try {
    execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
      '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1',
      '-keyout','key.pem','-out','cert.pem'], { cwd:dir, stdio:'ignore' })
    return { key:readFileSync(join(dir,'key.pem')), cert:readFileSync(join(dir,'cert.pem')) }
  } finally {
    rmSync(dir,{recursive:true})
  }
}

const tls = certificate()
setDefaultCACertificates([tls.cert.toString()])
const token = randomUUID()
const requests = []
const quotaPath = '/v1/accounts/weekly-quota'
const groupPath = '/v1/account-groups/fast-mode'
const server = createServer(tls,(req,res)=>{
  const authorized = req.headers.authorization === 'Bearer '+token
  requests.push([req.method,req.url,authorized,!!req.headers.cookie])
  res.writeHead(authorized ? 200 : 401,{'Content-Type':'application/json'})
  res.end(authorized ? JSON.stringify(req.url === groupPath ? groups() : fixture(Date.now())) : '')
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const address = 'https://127.0.0.1:'+server.address().port
let saved, save
const full = Promise.withResolvers()
const fast = Promise.withResolvers()
const denied = Promise.withResolvers()
const deadline = setTimeout(()=>{ throw Error('No expected status update') },5000)
activate({
  panels:{handle:(k,f)=>{if(k==='quota.save') save=f},post:()=>{}},
  secrets:{get:async()=>saved,set:async(_,value)=>{saved=value}},
  storage:{get:async()=>null,set:async()=>{},delete:async()=>{}},
  host:{call:async(method,p)=>{
    if(method==='secrets.protection') return {status:'os-keyring'}
    if(p.id==='title' && p.tooltip.includes('开发组 · Fast')) fast.resolve()
    if(p.id==='q7' && p.visible && p.text.includes('0%')) full.resolve()
    if(p.text.includes('401')) denied.resolve()
  }}
})
await save({address,token})
await Promise.all([full.promise,fast.promise])
await save({address,token:randomUUID()})
await denied.promise
clearTimeout(deadline)
server.close()
server.closeAllConnections()
assert.deepEqual(requests.filter(r=>r[2]).sort(),[groupPath,quotaPath].map(path=>['GET',path,true,false]))
// The first 401 cancels any other in-flight request.
const rejected = requests.filter(r=>!r[2])
assert.ok(rejected.length >= 1 && rejected.length <= 2)
for (const [method,path,,cookie] of rejected) {
  assert.equal(method,'GET')
  assert.ok([groupPath,quotaPath].includes(path))
  assert.equal(cookie,false)
}
console.log('HTTPS loopback passed: quota and Fast, 200, 401, GET only, no cookies')
