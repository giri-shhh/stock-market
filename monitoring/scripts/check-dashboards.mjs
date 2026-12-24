// Node 22+. Validate dashboard queries against the running local stack. No credentials needed.
// Optional GRAFANA_URL and GRAFANA_TOKEN check provisioned dashboard and data source access.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

const dir = new URL('../grafana/dashboards/', import.meta.url)
const files = readdirSync(dir).filter(name => name.endsWith('.json'))
const uids = new Set()
const counts = { prometheus: 0, loki: 0, tempo: 0 }
let total = 0
const grafana = process.env.GRAFANA_URL
const headers = process.env.GRAFANA_TOKEN ? { Authorization: 'Bearer ' + process.env.GRAFANA_TOKEN } : {}

async function get(url, headers = {}) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(15000) })
  if (!response.ok) throw new Error(url.pathname + ' HTTP ' + response.status + ' ' + (await response.text()).slice(0, 250))
  return response.json()
}

async function check(target) {
  const source = target.datasource.uid
  const query = (target.expr || target.query).replaceAll('$__rate_interval', '2m').replaceAll('$__range', '1h')
    .replaceAll('$stale', '3600').replace(/\$(provider|instance|application|environment|exchange|interval|asset_class)\b/g, '.*')
  assert(!/\$\w/.test(query), query)
  const url = new URL({
    prometheus: 'http://127.0.0.1:9090/api/v1/query',
    loki: 'http://127.0.0.1:3100/loki/api/v1/' + (target.queryType === 'instant' ? 'query' : 'query_range'),
    tempo: 'http://127.0.0.1:3200/api/search'
  }[source])
  url.searchParams.set(source === 'tempo' ? 'q' : 'query', query)
  if (source !== 'prometheus') url.searchParams.set('limit', '5')
  const result = await get(url)
  if (source !== 'tempo') assert.equal(result.status, 'success')
  counts[source]++
}

assert.equal(files.length, 11)
for (const file of files) {
  const dashboard = JSON.parse(readFileSync(new URL(file, dir)))
  assert(!uids.has(dashboard.uid))
  uids.add(dashboard.uid)
  assert.equal(dashboard.refresh, '10s')
  assert.equal(dashboard.time.from, 'now-1h')
  const ids = new Set()
  if (grafana) {
    const saved = await get(new URL('/api/dashboards/uid/' + dashboard.uid, grafana), headers)
    assert.equal(saved.dashboard.panels.length, dashboard.panels.length)
  }
  for (const panel of dashboard.panels) {
    assert(!ids.has(panel.id) && panel.gridPos.x + panel.gridPos.w <= 24 && panel.targets.length)
    ids.add(panel.id)
    total++
    for (const target of panel.targets) {
      try { await check(target) } catch (error) {
        console.error(file, panel.title, error.message)
        process.exitCode = 1
      }
    }
  }
}
if (grafana) {
  for (const uid of Object.keys(counts)) {
    const result = await get(new URL('/api/datasources/uid/' + uid + '/health', grafana), headers)
    assert.equal(result.status, 'OK', uid + ' ' + result.message)
  }
}
console.log({ dashboards: files.length, panels: total, validated: counts })
