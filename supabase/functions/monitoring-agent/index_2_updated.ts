import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.0'

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { persistSession: false, autoRefreshToken: false } },
)

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type' }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const hash = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))).map(b => b.toString(16).padStart(2, '0')).join('')
const randomCredential = () => `${crypto.randomUUID()}-${crypto.randomUUID()}-${crypto.randomUUID()}`

async function currentCredential(req: Request) {
  const auth = req.headers.get('authorization') || ''
  if (!auth.startsWith('Bearer ')) throw Object.assign(new Error('Missing agent credential'), { status: 401, code: 'MISSING_CREDENTIAL' })
  const raw = auth.slice(7).trim()
  if (!raw) throw Object.assign(new Error('Missing agent credential'), { status: 401, code: 'MISSING_CREDENTIAL' })
  const credentialHash = await hash(raw)
  const { data, error } = await supabase.from('agent_credentials').select('*').eq('credential_hash', credentialHash).is('revoked_at', null).maybeSingle()
  if (error) throw error
  if (!data || (data.expires_at && new Date(data.expires_at) <= new Date())) throw Object.assign(new Error('Agent credential is invalid or revoked'), { status: 401, code: 'INVALID_CREDENTIAL', permanent: true })
  const lastUsed = data.last_used_at ? new Date(data.last_used_at).getTime() : 0
  if (!lastUsed || Date.now() - lastUsed >= 5 * 60 * 1000) {
    await supabase.from('agent_credentials').update({ last_used_at: new Date().toISOString() }).eq('id', data.id)
  }
  return data
}

async function configuration(cred: any) {
  const { data: node, error: ne } = await supabase.from('monitoring_nodes').select('*').eq('id', cred.monitoring_node_id).eq('household_id', cred.household_id).single()
  if (ne) throw ne
  const { data: mapping, error: me } = await supabase.from('pool_router_mappings').select('*').eq('id', node.mapping_id).eq('household_id', cred.household_id).eq('active', true).single()
  if (me) throw me
  const { data: router, error: re } = await supabase.from('routers').select('*').eq('id', mapping.router_id).eq('household_id', cred.household_id).single()
  if (re) throw re
  const { data: pool, error: pe } = await supabase
    .from('device_pools')
    .select('id,name,weekday_method,weekday_limit,weekend_method,weekend_limit,active')
    .eq('id', mapping.pool_id)
    .eq('household_id', cred.household_id)
    .single()
  if (pe) throw pe

  const safeRouter = { ...router }
  for (const key of ['password','router_password','admin_password','adminPassword','secret','secret_key','service_role_key']) delete (safeRouter as any)[key]
  return { node, mapping, router: safeRouter, pool }
}

function localDateParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date)
  const get = (type: string) => parts.find(p => p.type === type)?.value || ''
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    weekday: get('weekday'),
    date: `${get('year')}-${get('month')}-${get('day')}`
  }
}

function zonedDateTimeToUtc(date: string, time: string, timeZone: string) {
  const [year, month, day] = date.split('-').map(Number)
  const [hour, minute, second = 0] = time.split(':').map(Number)
  let guess = new Date(Date.UTC(year, month - 1, day, hour, minute, second))

  for (let i = 0; i < 3; i++) {
    const p = new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(guess)
    const get = (type: string) => Number(p.find(x => x.type === type)?.value || 0)
    const represented = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'))
    const desired = Date.UTC(year, month - 1, day, hour, minute, second)
    guess = new Date(guess.getTime() + (desired - represented))
  }

  return guess
}

async function usageReport(cred: any) {
  const cfg = await configuration(cred)
  const timezone = 'Asia/Kolkata'
  const now = new Date()
  const local = localDateParts(now, timezone)
  const dayStart = zonedDateTimeToUtc(local.date, '00:00:00', timezone)
  const nextDate = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000)
  const nextLocal = localDateParts(nextDate, timezone)
  const dayEnd = zonedDateTimeToUtc(nextLocal.date, '00:00:00', timezone)

  const { data: devices, error: de } = await supabase
    .from('devices')
    .select('id,household_id,pool_id,name,device_type,identifier_type,identifier,normalized_identifier,active')
    .eq('household_id', cred.household_id)
    .eq('pool_id', cfg.mapping.pool_id)
    .eq('active', true)
  if (de) throw de

  const { data: sessions, error: se } = await supabase
    .from('activity_data')
    .select('id,device_id,mac_address,normalized_mac,on_time,off_time,duration,monitoring_node_id')
    .eq('household_id', cred.household_id)
    .eq('pool_id', cfg.mapping.pool_id)
    .lt('on_time', dayEnd.toISOString())
    .or(`off_time.is.null,off_time.gt.${dayStart.toISOString()}`)
  if (se) throw se

  return {
    usageDate: local.date,
    timezone,
    dayStart: dayStart.toISOString(),
    dayEnd: dayEnd.toISOString(),
    generatedAt: now.toISOString(),
    dayType: local.weekday === 'Sat' || local.weekday === 'Sun' ? 'WEEKEND' : 'WEEKDAY',
    pool: cfg.pool,
    devices: devices || [],
    sessions: sessions || []
  }
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const body = await req.json()
    const action = String(body.action || '')

    if (action === 'pair') {
      const agentCode = String(body.agentCode || '').trim()
      if (!agentCode) return json({ ok: false, message: 'Agent Code is required', code: 'INVALID_AGENT_CODE' }, 400)
      const { data: node, error } = await supabase.from('monitoring_nodes').select('*').eq('agent_code', agentCode).single()
      if (error || !node) return json({ ok: false, message: 'Invalid Monitoring Agent Code', code: 'INVALID_AGENT_CODE', permanent: true }, 401)
      // Do not allow a second installation to pair while this node has a recent heartbeat.
      const lastSeenMs = node.last_seen ? new Date(node.last_seen).getTime() : 0
      const recentlyActive = node.status !== 'OFFLINE'
        && Number.isFinite(lastSeenMs)
        && Date.now() - lastSeenMs < 5 * 60 * 1000
      if (recentlyActive) {
        return json({ ok: false, message: 'This Monitoring Agent is already running on another device.', code: 'AGENT_ALREADY_RUNNING' }, 409)
      }
      const credential = randomCredential()
      const credentialHash = await hash(credential)
      // Pairing must not revoke another installation's credential.
      const { error: ce } = await supabase.from('agent_credentials').insert({ credential_hash: credentialHash, monitoring_node_id: node.id, household_id: node.household_id })
      if (ce) throw ce
      const cfg = await configuration({ monitoring_node_id: node.id, household_id: node.household_id })
      return json({ ok: true, data: { credential, node: cfg.node, mapping: cfg.mapping, router: cfg.router, pool: cfg.pool } })
    }

    const cred = await currentCredential(req)
    if (action === 'authenticate') return json({ ok: true, data: { authenticated: true } })
    if (action === 'configuration') return json({ ok: true, data: await configuration(cred) })
    if (action === 'usage_report') return json({ ok: true, data: await usageReport(cred) })
    if (action === 'runtime_snapshot') {
      // One request returns the configuration, registered devices, open sessions and usage report.
      const cfg = await configuration(cred)
      const report = await usageReport(cred)
      const { data: openSessions, error: sessionError } = await supabase
        .from('activity_data')
        .select('id,device_id,pool_id,router_id,mapping_id,monitoring_node_id,mac_address,normalized_mac,on_time,off_time,duration')
        .eq('monitoring_node_id', cred.monitoring_node_id)
        .is('off_time', null)
      if (sessionError) throw sessionError
      return json({ ok: true, data: {
        node: cfg.node,
        mapping: cfg.mapping,
        router: cfg.router,
        pool: cfg.pool,
        devices: report.devices || [],
        openSessions: openSessions || [],
        usageReport: report
      } })
    }
    if (action === 'startup') {
      // Best-effort compare-and-set using the existing monitoring_nodes row.
      // This is deliberately not a distributed lease or a fencing mechanism.
      const { data: node, error: readError } = await supabase
        .from('monitoring_nodes')
        .select('id,household_id,status,last_seen')
        .eq('id', cred.monitoring_node_id)
        .eq('household_id', cred.household_id)
        .single()
      if (readError) throw readError

      const previousLastSeen = node.last_seen
      const lastSeenMs = previousLastSeen ? new Date(previousLastSeen).getTime() : 0
      const recentlyActive = node.status !== 'OFFLINE'
        && Number.isFinite(lastSeenMs)
        && Date.now() - lastSeenMs < 5 * 60 * 1000
      if (recentlyActive) {
        return json({ ok: true, data: { alreadyRunning: true, previousLastSeen } })
      }

      let claim = supabase.from('monitoring_nodes')
        .update({ status: 'ONLINE', last_seen: new Date().toISOString() })
        .eq('id', cred.monitoring_node_id)
        .eq('household_id', cred.household_id)
        .eq('status', node.status)
      claim = previousLastSeen === null ? claim.is('last_seen', null) : claim.eq('last_seen', previousLastSeen)
      const { data: claimed, error: claimError } = await claim.select('id').maybeSingle()
      if (claimError) throw claimError
      if (!claimed) {
        return json({ ok: true, data: { alreadyRunning: true, previousLastSeen } })
      }
      return json({ ok: true, data: { alreadyRunning: false, previousLastSeen } })
    }
    if (action === 'start_monitoring') {
      // Compare-and-set on the existing node row: concurrent starts cannot both win.
      const { data: node, error: readError } = await supabase.from('monitoring_nodes').select('status,last_seen').eq('id', cred.monitoring_node_id).eq('household_id', cred.household_id).single()
      if (readError) throw readError
      const recent = node.last_seen && Date.now() - new Date(node.last_seen).getTime() < 5 * 60 * 1000
      if (node.status !== 'OFFLINE' && recent) return json({ ok:false, message:'This Monitoring Agent appears to be already running on another device.', code:'AGENT_ALREADY_RUNNING' }, 409)
      const now = new Date().toISOString()
      let query = supabase.from('monitoring_nodes').update({ status:'ONLINE', last_seen:now }).eq('id', cred.monitoring_node_id).eq('household_id', cred.household_id).eq('status', node.status)
      query = node.last_seen === null ? query.is('last_seen', null) : query.eq('last_seen', node.last_seen)
      const { data: claimed, error: claimError } = await query.select('id').maybeSingle()
      if (claimError) throw claimError
      if (!claimed) return json({ ok:false, message:'Monitoring Node changed during startup; another agent may be running. Retry after checking.', code:'AGENT_START_CONFLICT' }, 409)
      return json({ ok:true, data:{ previousLastSeen:node.last_seen } })
    }
    if (action === 'heartbeat') {
      const status = ['ONLINE','DEGRADED','OFFLINE','ERROR'].includes(String(body.status)) ? String(body.status) : 'ONLINE'
      const { error } = await supabase.from('monitoring_nodes').update({ status, last_seen: new Date().toISOString() }).eq('id', cred.monitoring_node_id).eq('household_id', cred.household_id)
      if (error) throw error
      return json({ ok: true, data: { status } })
    }
    const cfg = await configuration(cred)

    if (action === 'registered_devices') {
      const { data, error } = await supabase.from('devices').select('id,household_id,pool_id,name,device_type,identifier_type,identifier,normalized_identifier,active').eq('household_id', cred.household_id).eq('pool_id', cfg.mapping.pool_id).eq('active', true)
      if (error) throw error
      return json({ ok: true, data: { devices: data || [] } })
    }
    if (action === 'open_sessions') {
      const { data, error } = await supabase.from('activity_data').select('id,device_id,pool_id,router_id,mapping_id,monitoring_node_id,mac_address,normalized_mac,on_time,off_time,duration').eq('monitoring_node_id', cred.monitoring_node_id).is('off_time', null)
      if (error) throw error
      return json({ ok: true, data: { sessions: data || [] } })
    }
    if (action === 'create_session') {
      const payload = { household_id: cred.household_id, device_id: body.deviceId, pool_id: body.poolId, router_id: body.routerId, mapping_id: body.mappingId, monitoring_node_id: cred.monitoring_node_id, mac_address: body.macAddress, normalized_mac: String(body.macAddress || '').trim().toLowerCase().replace(/[:-]/g,''), on_time: new Date().toISOString(), duration: 0 }
      if (payload.pool_id !== cfg.mapping.pool_id || payload.router_id !== cfg.mapping.router_id || payload.mapping_id !== cfg.mapping.id) return json({ ok:false, message:'Configuration changed; retry scan', code:'STALE_CONFIGURATION' }, 409)
      const { data, error } = await supabase.from('activity_data').insert(payload).select().single()
      if (error) throw error
      return json({ ok:true, data })
    }
    if (action === 'close_session') {
      const requestedOffTime = body.offTime || new Date().toISOString()
      const { data: current, error: qe } = await supabase.from('activity_data').select('id,on_time').eq('id', body.sessionId).eq('monitoring_node_id', cred.monitoring_node_id).is('off_time', null).single()
      if (qe) throw qe
      const requestedMs = new Date(requestedOffTime).getTime()
      if (!Number.isFinite(requestedMs)) return json({ ok:false, message:'Invalid session end time', code:'INVALID_TIME' }, 400)
      const offTime = new Date(Math.max(new Date(current.on_time).getTime(), Math.min(Date.now(), requestedMs))).toISOString()
      const duration = Math.max(0, Math.floor((new Date(offTime).getTime() - new Date(current.on_time).getTime()) / 60000))
      const { error } = await supabase.from('activity_data').update({ off_time: offTime, duration }).eq('id', body.sessionId).eq('monitoring_node_id', cred.monitoring_node_id).is('off_time', null)
      if (error) throw error
      return json({ ok:true, data:{ id:body.sessionId, off_time:offTime, duration } })
    }
    if (action === 'update_session_duration') {
      const { error } = await supabase.from('activity_data').update({ duration: Number(body.duration) || 0 }).eq('id', body.sessionId).eq('monitoring_node_id', cred.monitoring_node_id).is('off_time', null)
      if (error) throw error
      return json({ ok:true, data:{ id:body.sessionId, duration:Number(body.duration)||0 } })
    }
    return json({ ok:false, message:`Unsupported action: ${action}`, code:'UNSUPPORTED_ACTION' }, 400)
  } catch (e) {
    const status = Number((e as any)?.status || 500)
    return json({ ok:false, message:(e as any)?.message || 'Internal error', code:(e as any)?.code || 'INTERNAL_ERROR', permanent:(e as any)?.permanent === true }, status)
  }
})
