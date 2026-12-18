#!/usr/bin/env node
// bin/kv-probe.mjs — CLI for empirically testing whether an LLM endpoint isolates
// KV Prefix Cache by reasoning_effort bucket.
//
// Usage:
//   node bin/kv-probe.mjs --base-url http://127.0.0.1:18777/v1 --model deepseek-v4.1-flash --api-key "$KEY"
//   node bin/kv-probe.mjs --protocol openai-responses --base-url https://api.openai.com/v1 --model gpt-5 --api-key "$OPENAI_API_KEY"
//   node bin/kv-probe.mjs --protocol anthropic-messages --base-url https://api.anthropic.com/v1 --model claude-sonnet-4-6 --api-key "$ANTHROPIC_API_KEY"

import { runLiveKvProbe, applyProbeToConfigFile } from '../src/kv-probe-core.mjs'

function parseArgs(argv) {
  const out = {
    protocol: 'openai-chat',
    baseUrl: process.env.UPSTREAM_BASE_URL || '',
    apiKey: process.env.API_KEY || process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY || '',
    model: process.env.MODEL || '',
    effortA: 'low',
    effortB: 'high',
    timeoutMs: 30000,
    writeConfig: '',
    providerKey: '',
    help: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => argv[++i]
    if (a === '--help' || a === '-h') out.help = true
    else if (a === '--protocol' || a === '-p') out.protocol = next()
    else if (a === '--base-url' || a === '-u') out.baseUrl = next()
    else if (a === '--api-key' || a === '-k') out.apiKey = next()
    else if (a === '--model' || a === '-m') out.model = next()
    else if (a === '--effort-a') out.effortA = next()
    else if (a === '--effort-b') out.effortB = next()
    else if (a === '--timeout-ms') out.timeoutMs = Number(next() || 30000)
    else if (a === '--write-config' || a === '-w') out.writeConfig = next()
    else if (a === '--provider') out.providerKey = next()
  }
  return out
}

const args = parseArgs(process.argv.slice(2))

if (args.help || !args.baseUrl || !args.model) {
  console.log(`kv-probe — KV Prefix Cache effort-bucket isolation probe

Usage:
  node bin/kv-probe.mjs --base-url <URL> --model <MODEL> [options]

Options:
  -p, --protocol <type>      openai-chat (default) | openai-responses | anthropic-messages
  -u, --base-url <url>       Upstream API base URL (or env UPSTREAM_BASE_URL)
  -m, --model <id>           Model ID to probe (or env MODEL)
  -k, --api-key <key>        API key (or env API_KEY / OPENAI_API_KEY / ANTHROPIC_API_KEY)
      --effort-a <level>     Baseline effort (default: low)
      --effort-b <level>     Cross-bucket effort (default: high)
      --timeout-ms <ms>      Per-request timeout in ms (default: 30000)
  -w, --write-config <path>  Atomically write recommendedConfig into adaptive-effort.json (hot-reloaded)
      --provider <name>      Optional providerProfiles key when writing config
`)
  process.exit(args.help ? 0 : 1)
}

try {
  const report = await runLiveKvProbe(args)
  if (args.writeConfig) {
    applyProbeToConfigFile(args.writeConfig, report, args.providerKey)
    report.configWrittenTo = args.writeConfig
    if (args.providerKey) report.configProviderKey = args.providerKey
  }
  console.log(JSON.stringify(report, null, 2))
} catch (err) {
  console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }, null, 2))
  process.exit(1)
}
