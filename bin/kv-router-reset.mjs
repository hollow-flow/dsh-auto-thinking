#!/usr/bin/env node
// bin/kv-router-reset.mjs v3.1.1 — Safe pre/post-uninstall cleanup helper for DSH `reasoningEffort: auto`
//
// Scope: scans `<dshDir>/profiles/*/cordis.patch.yml` for `reasoningEffort: auto` entries, backs up
// each modified file first, and removes those lines so profiles return to DSH `Default`.
//
// Usage:
//   node bin/kv-router-reset.mjs --dry-run   # inspect profiles without modifying anything (default)
//   node bin/kv-router-reset.mjs --apply     # back up and remove `reasoningEffort: auto` from cordis.patch.yml
//   node bin/kv-router-reset.mjs --dsh-dir <path> [--apply]

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const AUTO_EFFORT_LINE_RE = /^[ \t]*reasoningEffort:[ \t]*["']?auto["']?(?:[ \t]+#.*)?[ \t]*$/gim
const AUTO_EFFORT_REMOVE_RE = /^[ \t]*reasoningEffort:[ \t]*["']?auto["']?(?:[ \t]+#.*)?[ \t]*(?:\r?\n|$)/gim

export function resetAutoEffortInDshDir(dshDir, { apply = false } = {}) {
  const result = {
    dshDir,
    apply: Boolean(apply),
    profilesScanned: 0,
    profilesWithAuto: [],
    backupsCreated: [],
    modifiedProfiles: [],
  }
  const profilesRoot = path.join(dshDir, 'profiles')
  if (!fs.existsSync(profilesRoot)) return result

  for (const entry of fs.readdirSync(profilesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const patchFile = path.join(profilesRoot, entry.name, 'cordis.patch.yml')
    if (!fs.existsSync(patchFile)) continue
    result.profilesScanned++
    const orig = fs.readFileSync(patchFile, 'utf8')
    const matches = orig.match(AUTO_EFFORT_LINE_RE)
    if (!matches || matches.length === 0) continue

    result.profilesWithAuto.push({ profile: entry.name, file: patchFile, count: matches.length })
    if (apply) {
      const ts = new Date().toISOString().replace(/[:.]/g, '-')
      const backupFile = `${patchFile}.bak-kv-reset-${ts}`
      fs.writeFileSync(backupFile, orig, 'utf8')
      result.backupsCreated.push(backupFile)

      const cleaned = orig.replace(AUTO_EFFORT_REMOVE_RE, '')
      fs.writeFileSync(patchFile, cleaned, 'utf8')
      result.modifiedProfiles.push(patchFile)
    }
  }
  return result
}

function parseCliArgs(argv) {
  const opts = { dshDir: path.join(os.homedir(), '.dsh'), apply: false, help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--apply') opts.apply = true
    else if (a === '--dry-run') opts.apply = false
    else if (a === '--dsh-dir' && argv[i + 1]) opts.dshDir = path.resolve(argv[++i])
    else if (a === '-h' || a === '--help') opts.help = true
  }
  return opts
}

function resolveRealPathSafe(p) {
  try {
    return typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(p) : fs.realpathSync(p)
  } catch {
    return null
  }
}

export function isDirectEntry(argv1 = process.argv[1], metaUrl = import.meta.url) {
  if (!argv1) return false
  const selfReal = resolveRealPathSafe(fileURLToPath(metaUrl))
  const entryReal = resolveRealPathSafe(path.resolve(argv1))
  if (!selfReal || !entryReal) return false
  return process.platform === 'win32' ? selfReal.toLowerCase() === entryReal.toLowerCase() : selfReal === entryReal
}

if (isDirectEntry()) {
  const opts = parseCliArgs(process.argv.slice(2))
  if (opts.help) {
    console.log(`kv-router-reset v3.1.1 — Reset persisted DSH "reasoningEffort: auto" selections before/after uninstalling

Usage:
  node bin/kv-router-reset.mjs --dry-run   Preview matching profiles without modifying files (default)
  node bin/kv-router-reset.mjs --apply     Back up and remove "reasoningEffort: auto" from profile cordis.patch.yml
  node bin/kv-router-reset.mjs --dsh-dir <dir> [--apply]

Note:
  Existing DSH chat sessions that previously used Auto (KV-Aware) can also be switched back to
  "Default" or any concrete level (Off/Low/High/Max) directly in the DSH composer dropdown.
`)
    process.exit(0)
  }
  const res = resetAutoEffortInDshDir(opts.dshDir, { apply: opts.apply })
  console.log(JSON.stringify(res, null, 2))
}
