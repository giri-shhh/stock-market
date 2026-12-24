// Run with Node 22+ from any directory. Grafana reads the checked-in JSON directly.
import { writeFileSync } from 'node:fs'

const prometheus = { type: 'prometheus', uid: 'prometheus' }
const loki = { type: 'loki', uid: 'loki' }
const tempo = { type: 'tempo', uid: 'tempo' }
const cyan = '#38D5F5', blue = '#559BFF', green = '#23D6A2', amber = '#FFBC58', red = '#FF5971'
const health = [red, 1, green], utilization = [green, 0.7, amber, 0.85, red]
const failures = [green, 1, red], latency = [green, 0.25, amber, 0.5, red]
const scope = 'job="market-pulse",environment=~"$environment",application=~"$application",instance=~"$instance"'
const provider = 'provider=~"$provider"', interval = 'interval=~"$interval"'
const log = '{job="trading",environment=~"$environment",application=~"$application"'
const alerts = 'ALERTS{alertstate="firing"}'
const metric = (name, filter = '') => name + '{' + scope + (filter ? ',' + filter : '') + '}'
const group = (label, expr) => (label ? 'sum by (' + label + ')' : 'sum') + '(' + expr + ')'
const rate = (name, label = '', filter = '') => group(label, 'rate(' + metric(name, filter) + '[$__rate_interval])')
const count = (name, label = '', filter = '') => 'round(' + group(label, 'increase(' + metric(name, filter) + '[$__range])') + ')'
const mean = (name, label, filter) => rate(name + '_seconds_sum', label, filter) + ' / ' + rate(name + '_seconds_count', label, filter)
const buckets = (name, label, filter) => rate(name + '_seconds_bucket', label ? 'le,' + label : 'le', filter)
const quantile = (name, q, label, filter) => 'histogram_quantile(' + q + ', ' + buckets(name, label, filter) + ')'
const api = 'http_server_requests', http = api + '_seconds_count'
const apiFilter = 'uri!~"/actuator.*|.*/stream"'
const requests = rate(http, '', apiFilter)
const errorRate = '(' + rate(http, '', apiFilter + ',status=~"5.."') + ' or (0 * ' + requests + ')) / ' + requests
const heap = 'sum(' + metric('jvm_memory_used_bytes', 'area="heap"') + ') / sum(' + metric('jvm_memory_max_bytes', 'area="heap"') + ' > 0)'
const cpu = 'max(' + metric('process_cpu_usage') + ')'
const provLatency = q => quantile('market_provider_latency', q, 'provider', provider + ',status="completed"')
const ticks = type => rate('market_ticks_' + type + '_total', 'provider', provider)
const socket = metric('market_websocket_connected', provider)
const jobs = 'job_name'
const jobAge = 'time() - (' + metric('market_job_last_success_timestamp_seconds') + ' > 0)'
const panels = []
let y = 0

function panel(title, expr, unit = 'short', legend = '', type = 'timeseries', colors = [cyan], ds = prometheus) {
  const options = {}
  const defaults = { unit, noValue: 'No samples', thresholds: { mode: 'absolute', steps: [] } }
  for (let i = 0; i < colors.length; i += 2) {
    defaults.thresholds.steps.push({ color: colors[i], value: i === 0 ? null : colors[i-1] })
  }
  defaults.color = colors.length > 1 ? { mode: 'thresholds' } : { mode: 'fixed', fixedColor: colors[0] }
  if (unit === 'percentunit') Object.assign(defaults, { min: 0, max: 1 })
  if (type === 'stat' || type === 'gauge') {
    Object.assign(options, { reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false },
      graphMode: 'area', colorMode: 'value', textMode: 'value', orientation: 'auto', wideLayout: true })
  } else if (type === 'timeseries') {
    if (legend.includes('{{') || Array.isArray(expr)) defaults.color = { mode: 'palette-classic' }
    defaults.custom = { drawStyle: 'line', lineWidth: 2, fillOpacity: 12, gradientMode: 'opacity',
      showPoints: 'never', spanNulls: false, axisColorMode: 'text' }
    options.legend = { displayMode: 'list', placement: 'bottom', showLegend: true }
    if (legend === '{{provider}}') options.legend.height = 62
    options.tooltip = { mode: 'multi', sort: 'desc', hideZeros: true }
  } else if (type === 'state-timeline') {
    Object.assign(options, { mergeValues: true, rowHeight: 0.78, showValue: 'never', alignValue: 'center' })
    defaults.custom = { fillOpacity: 85, lineWidth: 0, spanNulls: false }
  } else if (type === 'heatmap') {
    Object.assign(options, { calculate: false, color: { mode: 'scheme', scheme: 'Blues', steps: 64 },
      yAxis: { unit: 's' }, tooltip: { mode: 'single', yHistogram: true } })
  } else if (type === 'logs') {
    Object.assign(options, { showTime: true, wrapLogMessage: false, prettifyLogMessage: false, enableLogDetails: true, sortOrder: 'Descending' })
  } else if (type === 'table') Object.assign(options, { showHeader: true, cellHeight: 'sm' })
  const instant = type === 'table' || type === 'gauge' || (type === 'stat' && expr.includes('$__range'))
  const targets = (Array.isArray(expr) ? expr : [[expr, legend || title]]).map(([query, label], index) => {
    const base = { datasource: ds, refId: String.fromCharCode(65 + index) }
    if (ds === tempo) return { ...base, queryType: 'traceql', query, tableType: 'traces', limit: 30 }
    if (ds === loki) return { ...base, expr: query, legendFormat: label,
      queryType: instant ? 'instant' : 'range', maxLines: 200 }
    return { ...base, expr: query, legendFormat: label, instant, range: !instant,
      exemplar: type === 'timeseries', format: type === 'table' ? 'table' : type === 'heatmap' ? 'heatmap' : 'time_series' }
  })
  const overrides = []
  if (ds === prometheus && type === 'table') {
    overrides.push({ matcher: { id: 'byRegexp', options: '^(Time|job|application|service|version|environment|__name__)$' },
      properties: [{ id: 'custom.hidden', value: true }] })
    overrides.push({ matcher: { id: 'byRegexp', options: '^Value.*' },
      properties: [{ id: 'displayName', value: title }, { id: 'custom.width', value: 180 }] })
  }
  if (title === 'Alerts' || title.startsWith('Active incidents')) defaults.noValue = 'No series'
  return { title, type, datasource: ds, targets, options, fieldConfig: { defaults, overrides } }
}

function state(p, off = 'Offline', on = 'Online') {
  p.fieldConfig.defaults.mappings = [{ type: 'value', options: {
    0: { text: off, color: off === 'Idle' || off === 'Closed' ? blue : red },
    1: { text: on, color: green }
  } }, { type: 'special', options: { match: 'nan', result: { text: 'Unknown', color: 'gray' } } }]
  return p
}

const stat = (title, expr, unit, colors) => panel(title, expr, unit, '', 'stat', colors)
const gauge = (title, expr) => panel(title, expr, 'percentunit', '', 'gauge', utilization)
const time = (title, expr, unit, legend) => panel(title, expr, unit, legend)
const table = (title, expr, unit) => panel(title, expr, unit, '', 'table')
const heat = (title, expr) => panel(title, expr, 's', '{{le}}', 'heatmap')
const timeline = (title, expr, legend) => state(panel(title, expr, 'short', legend, 'state-timeline', health))
const logs = (title, expr) => panel(title, expr +
  ' | json | line_format `{{.operation}}  {{.message}}  {{.exception}}  "traceId":"{{.traceId}}"`',
  'short', '', 'logs', [cyan], loki)
const providerChart = (title, expr, unit) => time(title, expr, unit, '{{provider}}')
const providerCount = (title, name) => table(title, count('market_provider_' + name + '_total', 'provider', provider))
const providerState = () => timeline('WS state', socket, '{{provider}}')
const feedAge = () => providerChart('Time since last tick', metric('market_feed_age_seconds', provider), 's')
const tickRate = () => providerChart('Incoming ticks', ticks('received'), 'ops')
const jobChart = (title, expr, unit) => time(title, expr, unit, '{{job_name}}')
const cpuChart = () => time('CPU utilization', [[metric('system_cpu_usage'), 'System'], [metric('process_cpu_usage'), 'Trading']], 'percentunit')
const apiLatency = () => time('API latency', [0.5, 0.95, 0.99].map(q => [quantile(api, q, '', apiFilter), 'P' + q * 100]), 's')
const dbLatency = () => time('MongoDB latency \u00b7 P95', quantile('market_database_operation', 0.95, 'operation'), 's', '{{operation}}')
const traces = (title, filter) => panel(title,
  '{ resource.service.name =~ "$application" && resource.deployment.environment.name =~ "$environment"' + filter + ' }',
  'short', '', 'table', [blue], tempo)

function row(h, ...items) {
  const w = 24 / items.length
  items.forEach((p, i) => {
    p.id = panels.length + 1
    p.gridPos = { x: i*w, y, w, h }
    panels.push(p)
  })
  y += h
}

function variable(name, metricName, filter) {
  const query = 'label_values(' + metricName + (filter ? '{' + filter + '}' : '') + ', ' + name + ')'
  return { name, label: name[0].toUpperCase() + name.slice(1).replace('_', ' '), type: 'query',
    datasource: prometheus, query: { query, refId: 'VariableQuery' }, definition: query, refresh: 1,
    sort: 1, multi: true, includeAll: true, allValue: '.*', current: { text: 'All', value: '$__all' } }
}

function dashboard(uid, title, file, extra = []) {
  const list = [variable('environment', 'process_uptime_seconds', 'job="market-pulse"'),
    variable('application', 'process_uptime_seconds', 'job="market-pulse",environment=~"$environment"')]
  if (uid !== 'mp-traces') list.push(variable('instance', 'up', 'job="market-pulse"'))
  for (const name of extra) {
    if (name === 'stale') list.push({ type: 'custom', name, label: 'Stale after (seconds)', query: '300,900,3600,21600,86400',
      current: { text: '3600', value: '3600' } })
    else list.push(variable(name, name === 'provider' ? 'market_provider_requests_total'
      : name === 'interval' ? 'market_candles_generated_total' : 'market_session_open', scope))
  }
  const data = { uid, title, schemaVersion: 39, style: 'dark', timezone: 'Asia/Kolkata', editable: false,
    tags: ['market-pulse'], refresh: '10s', time: { from: 'now-1h', to: 'now' },
    links: [{ type: 'dashboards', title: 'Market Pulse', tags: ['market-pulse'], asDropdown: true,
      includeVars: true, keepTime: true, targetBlank: false, icon: 'dashboard' }],
    templating: { list }, panels }
  writeFileSync(new URL('../grafana/dashboards/' + file + '.json', import.meta.url), JSON.stringify(data, null, 2) + '\n')
  panels.length = 0
  y = 0
}

row(4,
  state(stat('Application', 'min(up{job="market-pulse",instance=~"$instance"})', 'short', health)),
  stat('Uptime', 'min(' + metric('process_uptime_seconds') + ')', 's', [blue]),
  stat('CPU', cpu, 'percentunit', utilization), stat('JVM heap', heap, 'percentunit', utilization),
  stat('API rate', requests, 'reqps'), stat('API P95', quantile(api, 0.95, '', apiFilter), 's', latency),
  stat('5xx rate', errorRate, 'percentunit', [green, 0.01, amber, 0.05, red]),
  stat('Alerts', 'count(' + alerts + ')', 'short', failures))
row(5, providerState(), feedAge(), stat('Ticks / sec', rate('market_ticks_received_total', '', provider), 'ops'),
  stat('Dropped ticks', count('market_ticks_dropped_total', '', provider), 'short', failures),
  stat('Subscriptions', 'sum(' + metric('market_active_subscriptions', provider) + ')', 'short', [blue]),
  stat('WebSocket clients', 'sum(' + metric('market_websocket_active_clients') + ')'))
row(8, tickRate(), providerChart('Provider latency \u00b7 P95', provLatency(0.95), 's'), apiLatency())
row(8, dbLatency(), cpuChart(), table('Active incidents \u00b7 Prometheus', alerts))
row(9, logs('Recent errors', log + ',level="ERROR"}'))
dashboard('market-pulse', '01 - Market Pulse Command Center', 'overview', ['provider'])

row(5, gauge('Process CPU', cpu), gauge('JVM heap', heap), stat('Uptime', 'min(' + metric('process_uptime_seconds') + ')', 's'),
  stat('Loaded classes', 'sum(' + metric('jvm_classes_loaded_classes') + ')'))
row(8, cpuChart(), time('Memory by area', group('area', metric('jvm_memory_used_bytes')), 'bytes', '{{area}}'),
  time('Memory pools', group('id', metric('jvm_memory_used_bytes')), 'bytes', '{{id}}'))
row(8, time('GC frequency', rate('jvm_gc_pause_seconds_count', 'action'), 'ops', '{{action}}'),
  time('Mean GC pause', mean('jvm_gc_pause', 'cause'), 's', '{{cause}}'),
  time('Thread states', group('state', metric('jvm_threads_states_threads')), 'short', '{{state}}'))
row(8, time('Virtual thread pinning', rate('jvm_threads_virtual_pinned_seconds_count'), 'ops', 'Pins'),
  time('File descriptors \u00b7 Unix', [[metric('process_files_open_files'), 'Open'], [metric('process_files_max_files'), 'Limit']]),
  time('Direct buffers', metric('jvm_buffer_memory_used_bytes', 'id="direct"'), 'bytes', 'Allocated'))
row(7, time('Tomcat sessions', metric('tomcat_sessions_active_current_sessions'), 'short', '{{instance}}'),
  time('Virtual thread submission failures', rate('jvm_threads_virtual_submit_failed_total'), 'ops', 'Failed'))
dashboard('mp-jvm', '02 - JVM and System Performance', '02-jvm')

row(5, stat('Requests / sec', requests, 'reqps'), ...[0.5, 0.95, 0.99].map(q =>
  stat('P' + q * 100 + ' latency', quantile(api, q, '', apiFilter), 's', latency)),
  stat('5xx rate', errorRate, 'percentunit', [green, 0.01, amber, 0.05, red]),
  stat('Active requests', 'sum(' + metric('http_server_requests_active_seconds_gcount') + ')'))
row(9, time('Throughput by endpoint', 'topk(10, ' + rate(http, 'method,uri', apiFilter) + ')', 'reqps', '{{method}} {{uri}}'),
  time('HTTP responses', rate(http, 'status', apiFilter), 'reqps', '{{status}}'))
row(9, apiLatency(), heat('Response time distribution', buckets(api, '', apiFilter)))
row(9, table('Slowest endpoints \u00b7 P95', 'topk(10, ' + quantile(api, 0.95, 'method,uri', apiFilter) + ')', 's'),
  time('HTTP clients \u00b7 P95', quantile('http_client_requests', 0.95, 'method'), 's', '{{method}}'))
dashboard('mp-api', '03 - API Performance', '03-api')

row(5, ...['received', 'processed', 'dropped', 'duplicate', 'out_of_order'].map(name =>
  stat('Ticks \u00b7 ' + name.replaceAll('_', ' '), count('market_ticks_' + name + '_total', '', provider), 'short',
    ['received', 'processed'].includes(name) ? [cyan] : failures)),
  stat('Subscribed channels', 'sum(' + metric('market_active_subscriptions', provider) + ')'))
row(8, tickRate(), providerChart('Processed ticks', ticks('processed'), 'ops'), feedAge())
row(8, providerChart('Exchange to receipt \u00b7 mean', mean('market_feed_latency', 'provider', provider), 's'),
  heat('Processing time distribution', buckets('market_tick_processing', '', provider)))
row(8, time('Benchmark age', metric('market_benchmark_age_seconds'), 's', '{{benchmark}}'),
  state(panel('Regular market sessions', metric('market_session_open', 'exchange=~"$exchange",asset_class=~"$asset_class"') + " >= 0",
    'short', '{{exchange}}', 'state-timeline', [blue, 1, green]), 'Closed', 'Open'),
  providerChart('Instruments tracked', metric('market_instruments_tracked', provider)))
dashboard('mp-live', '04 - Live Market Data', '04-live', ['provider', 'exchange', 'asset_class'])

row(5, stat('Upstream connections', 'sum(' + socket + ')'), stat('Frontend SSE clients', 'sum(' + metric('market_sse_active_connections') + ')'),
  stat('Pending messages', 'sum(' + metric('market_pending_messages') + ')', 'short', [cyan, 100, amber, 500, red]),
  stat('SSE drops', count('market_data_sse_events_dropped_total'), 'short', failures))
row(8, providerState(), providerChart('Reconnections', rate('market_websocket_reconnects_total', 'provider', provider), 'ops'))
row(8, ...['received', 'sent'].map(name => providerChart('Messages ' + name, rate('market_websocket_messages_' + name + '_total', 'provider', provider), 'ops')))
row(7, time('Broadcast latency \u00b7 P95', quantile('market_broadcast_duration', 0.95), 's', 'SSE'),
  providerChart('Connection errors', rate('market_websocket_errors_total', 'provider', provider), 'ops'))
dashboard('mp-sockets', '05 - WebSocket and SSE', '05-sockets', ['provider'])

const providers = rate('market_provider_requests_total', 'provider', provider)
const errors = rate('market_provider_errors_total', 'provider', provider)
row(9, timeline('Availability \u00b7 last completed attempt', metric('market_provider_available', provider) + " >= 0", '{{provider}}'),
  table('Last successful communication', 'max by (provider) (' + metric('market_provider_last_success_timestamp_seconds', provider) + ' > 0) * 1000', 'dateTimeAsIso'))
row(8, providerChart('Request throughput', providers, 'reqps'),
  providerChart('Success rate', '1 - ' + errors + ' / ' + providers, 'percentunit'))
row(8, providerChart('P95 latency', provLatency(0.95), 's'), providerChart('P99 latency', provLatency(0.99), 's'))
row(8, providerCount('Rate limits', 'rate_limit'), providerCount('Timeouts', 'timeouts'),
  providerCount('Retries', 'retries'), providerCount('Errors', 'errors'))
dashboard('mp-providers', '06 - External Providers', '06-providers', ['provider'])

row(5, state(stat('Database \u00b7 exporter', 'min(mongodb_up{job="mongodb"})', 'short', health)),
  stat('Active server connections', 'sum(mongodb_ss_connections{job="mongodb",conn_type="active"})'),
  gauge('Driver pool in use', 'sum(' + metric('mongodb_driver_pool_checkedout') + ') / sum(' + metric('mongodb_driver_pool_size') + ')'),
  stat('Waiting for connection', 'sum(' + metric('mongodb_driver_pool_waitqueuesize') + ')'),
  stat('Operation errors', count('market_database_errors_total'), 'short', failures),
  gauge('Filesystem used', 'max(mongodb_dbstats_fsUsedSize{job="mongodb"} / mongodb_dbstats_fsTotalSize{job="mongodb"})'))
row(8, time('Commands \u00b7 reads and writes', rate('market_database_operation_seconds_count', 'operation'), 'ops', '{{operation}}'), dbLatency())
row(8, time('Slow commands \u00b7 over 200 ms', 'max by (operation) (' + metric('market_database_operation_seconds_max') + ') > 0.2', 's', '{{operation}}'),
  time('Documents ingested', 'sum by (doc_op_type) (rate(mongodb_ss_metrics_document{job="mongodb",doc_op_type=~"inserted|updated"}[$__rate_interval]))', 'ops', '{{doc_op_type}}'))
row(7, time('Resident memory', 'mongodb_ss_mem_resident{job="mongodb"} * 1024 * 1024', 'bytes', '{{instance}}'),
  time('Storage by database', 'mongodb_dbstats_storageSize{job="mongodb"}', 'bytes', '{{database}}'),
  time('Mean bulk write', mean('market_batch_write'), 's', 'Batch'))
row(6, time('Application cache', [['sum(' + metric('market_cache_entries') + ')', 'Entries']]),
  time('Cache activity', ['hits', 'misses', 'evictions'].map(key => [rate('market_cache_' + key + '_total'), key]), 'ops'))
dashboard('mp-mongo', '07 - MongoDB Performance', '07-mongo')

row(5, stat('Missing candles', count('market_candles_missing_total'), 'short', failures),
  stat('Backfilled candles', count('market_candles_backfilled_total')),
  stat('Refresh failures', count('market_option_chain_errors_total', '', provider), 'short', failures),
  stat('Indicator errors', count('market_indicator_errors_total'), 'short', failures))
row(8, providerChart('Chain age', metric('market_option_chain_age_seconds', provider), 's'),
  providerChart('Mean refresh time', mean('market_option_chain_refresh', 'provider', provider), 's'),
  providerChart('Strikes in last chain', metric('market_option_chain_strikes', provider)))
row(8, time('Greeks \u00b7 provider decode', mean('market_greeks_calculation'), 's', 'Mean'),
  time('Put / call ratio calculation', mean('market_pcr_calculation'), 's', 'Mean'),
  time('Indicator latency', mean('market_indicator_calculation', 'indicator'), 's', '{{indicator}}'))
row(8, time('Candle throughput', ['generated', 'updated'].map(key =>
  [rate('market_candles_' + key + '_total', 'interval', interval), '{{interval}} ' + key]), 'ops'),
  time('Candle generation', mean('market_candle_generation', 'interval', interval), 's', '{{interval}}'))
dashboard('mp-options', '08 - Options and Candle Analytics', '08-options', ['provider', 'interval'])

row(5, stat('Running jobs', 'sum(' + metric('market_job_running') + ')'),
  stat('Executions', count('market_job_executions_total')),
  stat('Failures', count('market_job_failures_total'), 'short', failures),
  stat('Alpaca history queue', 'sum(' + metric('alpaca_history_queue_size') + ')'))
row(9, state(table('Job status', metric('market_job_running')), 'Idle', 'Running'),
  table('Last success', '(' + metric('market_job_last_success_timestamp_seconds') + ' > 0) * 1000', 'dateTimeAsIso'))
row(9, state(panel('Running at scrape time', metric('market_job_running'), 'short', '{{job_name}}',
  'state-timeline', [blue, 1, green]), 'Idle', 'Running'),
  table('Stale jobs \u00b7 time since last success', '(' + jobAge + ') > $stale', 's'))
row(8, jobChart('Mean execution duration', mean('market_job_execution', jobs), 's'),
  jobChart('Executions per second', rate('market_job_executions_total', jobs), 'ops'))
row(8, table('Job failures', count('market_job_failures_total', jobs)),
  time('Historical sync \u00b7 candles persisted', [[rate('market_candles_backfilled_total'), 'CoinDCX'],
    [rate('alpaca_history_candles_persisted_total'), 'Alpaca']], 'ops'))
dashboard('mp-jobs', '09 - Scheduled Jobs', '09-jobs', ['stale'])

row(10, logs('Application logs \u00b7 expand a line to open its trace', log + '}'))
row(7, panel('Log levels', 'sum by (level) (rate(' + log + '} [2m]))', 'ops', '{{level}}', 'timeseries', [cyan], loki),
  panel('Errors per second', 'sum(rate(' + log + ',level="ERROR"} [2m]))', 'ops', 'Errors', 'timeseries', [red], loki))
row(8, panel('Top exceptions', 'topk(10, sum by (exception) (count_over_time(' + log +
  '} | json | exception != "" | __error__="" [$__range])))', 'short', '{{exception}}', 'table', [amber], loki),
  logs('Provider warnings and errors', log + ',level=~"WARN|ERROR"} | json provider | provider != "" | __error__=""'))
row(10, traces('Slow spans \u00b7 over 500 ms', ' && duration > 500ms'), traces('Trace search \u00b7 open a span for logs', ''))
dashboard('mp-traces', '10 - Logs and Distributed Traces', '10-traces')

row(5, stat('News items / sec', rate('market_news_received_total'), 'ops'),
  stat('Duplicate articles', count('market_news_duplicates_total'), 'short', [amber]),
  stat('RHP processing failures', count('market_rhp_processing_errors_total'), 'short', failures))
row(8, time('Article ingestion', mean('market_news_ingestion'), 's', 'Mean'),
  providerChart('News and IPO provider failures', rate('market_provider_errors_total', 'provider',
    'provider=~"marketaux|newsdata|upstox|ipo_documents"'), 'ops'))
row(8, time('IPO page refresh', mean('market_ipo_refresh'), 's', 'Mean'),
  table('RHP downloads', count('market_rhp_download_total', 'status')),
  time('RHP extraction duration', mean('market_rhp_processing'), 's', 'Mean'))
dashboard('mp-news', '11 - News and IPO Pipelines', '11-news')
