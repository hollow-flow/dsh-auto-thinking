// Browser half of dsh-auto-thinking v3.2.0 — zero-build, zero-dependency composer quick pill,
// popover panel, native customizable shortcuts, and plugin-page control cockpit.
// Uses DSH's lazy-CJS module protocol (`window.__ModuleLoader__.load`), host `react`, and
// native `var(--dsw-alias-...)` theme variables. Stands down silently when `dsh-auto-thinking/api`
// returns 401/403/404 or is unreachable (headless / non-loopback / unauthenticated / disabled).
window.__ModuleLoader__.load({
  id: 'dsh-auto-thinking',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    var API_PATH = 'dsh-auto-thinking/api'
    var PRESET_KEYS = ['fast', 'balanced', 'deep']
    var SHORTCUT_IDS = {
      cycle: 'auto-thinking.cycle-preset',
      panel: 'auto-thinking.toggle-panel',
    }
    var PROBE_INTERVAL_MS = 30000
    var FLASH_DURATION_MS = 650

    var TEXT = {
      zh: {
        quickLabel: 'Auto 思考预设',
        title: 'Auto Thinking 自适应思考路由',
        subtitle: 'KV-Cache 感知路由遥测、预设切换与会话锁档控制',
        loading: '加载中…',
        refresh: '刷新',
        close: '关闭',
        modeLabel: '模式',
        providersLabel: '渠道',
        noProviders: '暂无已增强渠道',
        statTurns: '路由轮次',
        statLocks: 'KV 锁档次数',
        statHitRate: '实测缓存命中率',
        statEscalations: '自动救场升档',
        noSamples: '暂无采样',
        estSaved: '估算节省思考 Token',
        estSavedHint: '相对静态 high（Heuristic 2400 tok/轮）',
        presetTitle: '思考预设',
        presetFast: '⚡ 极速',
        presetBalanced: '⚖️ 均衡',
        presetDeep: '🧠 深度',
        lockToggle: '首轮锁档保缓存',
        lockShortOn: '🔒 首轮锁档: 开',
        lockShortOff: '🔓 首轮锁档: 关',
        lockHint: 'Turn 1 选档后锁定后续轮次，避免跨桶切档炸 KV 缓存',
        auditToggle: '审计日志（5MB 轮转）',
        auditHint: '默认关闭，开启后写入 ~/.dsh/kv-router-dsh.log',
        clearSessions: '清空会话锁档',
        resetSessionShort: '🔓 重置会话锁档 (R)',
        cleared: '已清空会话锁档记忆',
        saved: '已保存',
        saveFailed: '保存失败',
        loadFailed: '无法读取状态',
        recentTitle: '最近 5 条路由轨迹',
        noTraces: '暂无路由记录',
        enableAutoSession: '为本会话开启 Auto',
        disableAutoSession: 'Auto 已开启 · 切回默认',
        sessionAutoHint: '当前会话模型支持 Auto 档位，点击即可一键切换',
        shortcutCycleLabel: '切换 Auto 思考预设',
        shortcutPanelLabel: '打开/收起 Auto 思考快捷面板',
        shortcutCycleShort: '切换预设',
        shortcutPanelShort: '快捷面板',
        shortcutHintTitle: '快捷键（可在 设置 → 快捷键 自定义）',
        miniTurns: '轮次',
        miniHit: '命中',
        miniLast: '最近',
        popoverHints: '1/2/3 切预设 · R 清锁档 · Esc 关闭',
        autoActiveDot: '当前会话已启用 Auto',
        autoInactiveDot: '当前会话未启用 Auto',
      },
      en: {
        quickLabel: 'Auto Thinking Preset',
        title: 'Auto Thinking Router',
        subtitle: 'KV-cache-aware routing telemetry, preset switcher & session lock controls',
        loading: 'Loading…',
        refresh: 'Refresh',
        close: 'Close',
        modeLabel: 'Mode',
        providersLabel: 'Providers',
        noProviders: 'None',
        statTurns: 'Routed Turns',
        statLocks: 'KV Locks',
        statHitRate: 'Cache Hit Rate',
        statEscalations: 'Auto Escalations',
        noSamples: 'No samples',
        estSaved: 'Est. saved reasoning tokens',
        estSavedHint: 'vs static high (heuristic 2400 tok/turn)',
        presetTitle: 'Preset',
        presetFast: '⚡ Fast',
        presetBalanced: '⚖️ Balanced',
        presetDeep: '🧠 Deep',
        lockToggle: 'Lock after Turn 1',
        lockShortOn: '🔒 Turn-1 Lock: On',
        lockShortOff: '🔓 Turn-1 Lock: Off',
        lockHint: 'Keep effort locked across turns to avoid KV bucket invalidation',
        auditToggle: 'Audit log (5 MB rotation)',
        auditHint: 'Off by default; writes to ~/.dsh/kv-router-dsh.log when enabled',
        clearSessions: 'Clear Session Locks',
        resetSessionShort: '🔓 Reset Locks (R)',
        cleared: 'Session locks cleared',
        saved: 'Saved',
        saveFailed: 'Save failed',
        loadFailed: 'Failed to load status',
        recentTitle: 'Last 5 Routing Traces',
        noTraces: 'No routing traces yet',
        enableAutoSession: 'Enable Auto for Session',
        disableAutoSession: 'Auto On · Switch Back',
        sessionAutoHint: 'This session model supports Auto effort; click to toggle',
        shortcutCycleLabel: 'Cycle Auto Thinking Preset',
        shortcutPanelLabel: 'Toggle Auto Thinking Quick Panel',
        shortcutCycleShort: 'Cycle',
        shortcutPanelShort: 'Panel',
        shortcutHintTitle: 'Shortcuts (customizable in Settings → Shortcuts)',
        miniTurns: 'Turns',
        miniHit: 'Hit',
        miniLast: 'Last',
        popoverHints: '1/2/3 preset · R reset locks · Esc close',
        autoActiveDot: 'Auto enabled for this session',
        autoInactiveDot: 'Auto disabled for this session',
      },
    }

    function pickLabels(activeLocale) {
      var docLang =
        typeof document !== 'undefined' && document.documentElement ? document.documentElement.lang : ''
      var navLang = typeof navigator !== 'undefined' ? navigator.language : ''
      var lang = String(activeLocale || docLang || navLang || 'en').toLowerCase()
      return lang.indexOf('zh') === 0 ? TEXT.zh : TEXT.en
    }

    function readLocaleFromRef(localeRef) {
      var locale = localeRef && localeRef.current
      if (!locale || typeof locale.getSnapshot !== 'function') return ''
      var snap = locale.getSnapshot()
      return snap && snap.active ? snap.active : ''
    }

    function formatPct(rate, samples, fallback) {
      if (!samples || samples <= 0) return fallback
      return (Number(rate || 0) * 100).toFixed(1) + '%'
    }

    function formatInt(n) {
      var num = Number(n || 0)
      if (!isFinite(num)) return '0'
      return Math.round(num).toLocaleString()
    }

    function presetLabel(t, key) {
      return key === 'fast' ? t.presetFast : key === 'deep' ? t.presetDeep : t.presetBalanced
    }

    function formatShortcutKeys(keys) {
      if (!Array.isArray(keys) || keys.length === 0) return ''
      var out = ''
      var prev = ''
      for (var i = 0; i < keys.length; i++) {
        var part = String(keys[i] || '')
        if (!part) continue
        if (part === '+') {
          if (out.length > 0 && prev !== '+') {
            out += '+'
            prev = '+'
          }
        } else {
          if (out.length > 0 && prev !== '+' && prev.length > 1) {
            out += '+'
          }
          out += part
          prev = part
        }
      }
      return out
    }

    function readShortcutHints(shortcutsService) {
      var out = { cycle: '', panel: '' }
      if (!shortcutsService || !shortcutsService.catalog || typeof shortcutsService.catalog.getSnapshot !== 'function') {
        return out
      }
      var rows = shortcutsService.catalog.getSnapshot()
      if (!Array.isArray(rows)) return out
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i]
        if (!row) continue
        if (row.id === SHORTCUT_IDS.cycle) out.cycle = formatShortcutKeys(row.keys)
        else if (row.id === SHORTCUT_IDS.panel) out.panel = formatShortcutKeys(row.keys)
      }
      return out
    }

    function isHiddenStatus(status) {
      return status === 401 || status === 403 || status === 404
    }

    var PENDING_PANEL_ID = '__pending__'

    function isEditableTarget(target) {
      if (!target || typeof target !== 'object') return false
      var tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : ''
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
      return target.isContentEditable === true
    }

    function isInsideNode(node, target) {
      if (!node || !target) return false
      if (node === target) return true
      if (typeof node.contains === 'function') {
        try {
          return Boolean(node.contains(target))
        } catch {
          return false
        }
      }
      return false
    }

    function safeFocus(el) {
      if (!el || el.isConnected === false || typeof el.focus !== 'function') return
      try {
        el.focus({ preventScroll: true })
      } catch {
        // Ignore focus failures in synthetic or restricted environments
      }
    }

    function depthToAncestor(el, target) {
      var cur = el
      var depth = 0
      while (cur && depth < 16) {
        if (typeof document !== 'undefined' && (cur === document.body || cur === document.documentElement)) {
          return Infinity
        }
        if (isInsideNode(cur, target)) return depth
        cur = cur.parentElement || cur.parentNode
        depth++
      }
      return Infinity
    }

    function computePopoverPosition(triggerEl, dialogEl, canPortal) {
      var fallback = {
        position: 'absolute',
        bottom: 'calc(100% + 8px)',
        right: 0,
      }
      if (canPortal !== true) return fallback
      if (typeof window === 'undefined' || !(window.innerWidth > 0)) return fallback
      if (!triggerEl || typeof triggerEl.getBoundingClientRect !== 'function') return fallback
      var rect
      try {
        rect = triggerEl.getBoundingClientRect()
      } catch {
        return fallback
      }
      if (!rect || !(rect.width > 0 || rect.height > 0)) return fallback

      var margin = 12
      var topMargin = margin
      if (
        typeof window.getComputedStyle === 'function' &&
        typeof document !== 'undefined' &&
        document.documentElement
      ) {
        try {
          var rawTop = window.getComputedStyle(document.documentElement).getPropertyValue('--dsh-frame-overlay-top')
          var parsedTop = parseFloat(rawTop)
          if (isFinite(parsedTop) && parsedTop > 0) {
            topMargin = Math.max(margin, parsedTop)
          }
        } catch {
          // keep default topMargin
        }
      }
      var gap = 8
      var vw = window.innerWidth
      var vh = window.innerHeight > 0 ? window.innerHeight : 0
      var popW = Math.min(286, Math.max(0, vw - margin * 2))
      var left = Math.min(Math.max(margin, rect.right - popW), Math.max(margin, vw - popW - margin))

      var estH = 260
      if (dialogEl && typeof dialogEl.getBoundingClientRect === 'function') {
        try {
          var dRect = dialogEl.getBoundingClientRect()
          if (dRect && dRect.height > 0) estH = dRect.height
        } catch {
          // keep estimated height
        }
      }

      if (vh > 0) {
        var spaceAbove = rect.top - gap - topMargin
        var spaceBelow = vh - rect.bottom - gap - margin
        if (spaceAbove >= estH || spaceAbove >= spaceBelow) {
          return {
            position: 'fixed',
            left: Math.round(left) + 'px',
            bottom: Math.round(Math.max(margin, vh - rect.top + gap)) + 'px',
            maxHeight: Math.round(Math.max(120, spaceAbove)) + 'px',
            overflowY: 'auto',
          }
        }
        return {
          position: 'fixed',
          left: Math.round(left) + 'px',
          top: Math.round(Math.max(topMargin, rect.bottom + gap)) + 'px',
          maxHeight: Math.round(Math.max(120, spaceBelow)) + 'px',
          overflowY: 'auto',
        }
      }

      return {
        position: 'fixed',
        left: Math.round(left) + 'px',
        top: Math.round(Math.max(topMargin, rect.bottom + gap)) + 'px',
      }
    }

    function createStore(fetchFn) {
      var doFetch = typeof fetchFn === 'function' ? fetchFn : function () { return fetch.apply(null, arguments) }
      var listeners = new Set()
      var flashTimer = null
      var nextInstanceSeq = 1
      var mountedInstances = []
      var instanceGetters = {}
      var activeInstanceId = null
      var pendingClaimId = null
      var state = {
        data: null,
        loading: false,
        busy: false,
        note: '',
        hidden: false,
        panelInstanceId: null,
        flashing: false,
        servicesVersion: 0,
        shortcutKeys: { cycle: '', panel: '' },
      }

      function emit() {
        listeners.forEach(function (fn) {
          try {
            fn()
          } catch {
            // Keep sibling subscribers healthy
          }
        })
      }

      function setState(partial) {
        var next = Object.assign({}, state, partial)
        var changed = false
        var keys = Object.keys(partial)
        for (var i = 0; i < keys.length; i++) {
          if (state[keys[i]] !== next[keys[i]]) {
            changed = true
            break
          }
        }
        if (!changed) return
        state = next
        emit()
      }

      function getSnapshot() {
        return state
      }

      function subscribe(listener) {
        listeners.add(listener)
        return function () {
          listeners.delete(listener)
        }
      }

      function allocateInstanceId() {
        return 'at-inst-' + nextInstanceSeq++
      }

      function registerInstance(id, getContainer) {
        if (mountedInstances.indexOf(id) < 0) mountedInstances.push(id)
        if (typeof getContainer === 'function') instanceGetters[id] = getContainer
        activeInstanceId = id
        if (state.panelInstanceId === PENDING_PANEL_ID && (!pendingClaimId || pendingClaimId === id)) {
          pendingClaimId = null
          setState({ panelInstanceId: id })
        }
        return function () {
          var idx = mountedInstances.indexOf(id)
          if (idx >= 0) mountedInstances.splice(idx, 1)
          delete instanceGetters[id]
          if (pendingClaimId === id) pendingClaimId = null
          if (activeInstanceId === id) {
            activeInstanceId = mountedInstances.length > 0 ? mountedInstances[mountedInstances.length - 1] : null
          }
          if (state.panelInstanceId === id) {
            setState({ panelInstanceId: null })
          }
        }
      }

      function setActiveInstance(id) {
        if (id) activeInstanceId = id
      }

      function resolveTargetInstanceId() {
        var focusEl = typeof document !== 'undefined' ? document.activeElement : null
        if (focusEl && mountedInstances.length > 0) {
          var bestId = null
          var bestDepth = Infinity
          for (var i = 0; i < mountedInstances.length; i++) {
            var candId = mountedInstances[i]
            var getter = instanceGetters[candId]
            var el = typeof getter === 'function' ? getter() : null
            if (!el) continue
            var d = depthToAncestor(el, focusEl)
            if (d < bestDepth) {
              bestDepth = d
              bestId = candId
            }
          }
          if (bestId) return bestId
        }
        if (activeInstanceId && mountedInstances.indexOf(activeInstanceId) >= 0) return activeInstanceId
        return mountedInstances.length > 0 ? mountedInstances[mountedInstances.length - 1] : PENDING_PANEL_ID
      }

      function isPanelOpenFor(instanceId, snap) {
        var cur = snap || state
        if (!cur || cur.panelInstanceId === null) return false
        if (cur.panelInstanceId === instanceId) return true
        if (cur.panelInstanceId === PENDING_PANEL_ID) {
          if (!pendingClaimId) pendingClaimId = instanceId
          return pendingClaimId === instanceId
        }
        return false
      }

      function triggerFlash() {
        if (flashTimer) clearTimeout(flashTimer)
        setState({ flashing: true })
        flashTimer = setTimeout(function () {
          flashTimer = null
          setState({ flashing: false })
        }, FLASH_DURATION_MS)
        if (flashTimer && typeof flashTimer.unref === 'function') flashTimer.unref()
      }

      function load() {
        setState({ loading: true })
        return Promise.resolve()
          .then(function () {
            return doFetch(API_PATH)
          })
          .then(function (res) {
            if (!res || isHiddenStatus(res.status)) {
              pendingClaimId = null
              setState({ hidden: true, loading: false, panelInstanceId: null })
              return null
            }
            return res.json().then(function (body) {
              if (!res.ok) throw new Error(body && body.error ? body.error : 'HTTP ' + res.status)
              return body
            })
          })
          .then(function (body) {
            if (!body) return null
            setState({ data: body, hidden: false, loading: false, note: '' })
            return body
          })
          .catch(function () {
            pendingClaimId = null
            setState({ hidden: true, loading: false, panelInstanceId: null })
            return null
          })
      }

      function patch(payload, okMessage) {
        setState({ busy: true, note: '' })
        return Promise.resolve()
          .then(function () {
            return doFetch(API_PATH, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(payload),
            })
          })
          .then(function (res) {
            if (!res || isHiddenStatus(res.status)) {
              pendingClaimId = null
              setState({ hidden: true, busy: false, panelInstanceId: null })
              return null
            }
            return res.json().then(function (body) {
              if (!res.ok) throw new Error(body && body.error ? body.error : 'HTTP ' + res.status)
              return body
            })
          })
          .then(function (body) {
            if (!body) {
              setState({ busy: false })
              return null
            }
            setState({ data: body, hidden: false, busy: false, note: okMessage || '' })
            return body
          })
          .catch(function (err) {
            var nextNote = (err && err.message) || 'Save failed'
            setState({ busy: false, note: nextNote })
            return null
          })
      }

      function cyclePreset(labelForKey) {
        var doCycle = function (currentData) {
          var current = (currentData && currentData.config && currentData.config.preset) || 'balanced'
          var idx = PRESET_KEYS.indexOf(current)
          var nextPreset = PRESET_KEYS[(idx >= 0 ? idx + 1 : 0) % PRESET_KEYS.length]
          var okMsg = typeof labelForKey === 'function' ? labelForKey(nextPreset) : nextPreset
          triggerFlash()
          return patch({ preset: nextPreset }, okMsg)
        }
        if (state.data) return doCycle(state.data)
        return load().then(function (body) {
          if (!body) return null
          return doCycle(body)
        })
      }

      function togglePanel(instanceId, forceOpen) {
        if (typeof instanceId === 'boolean') {
          forceOpen = instanceId
          instanceId = null
        }
        var targetId = typeof instanceId === 'string' && instanceId ? instanceId : null
        var nextId
        if (typeof forceOpen === 'boolean') {
          nextId = forceOpen ? (targetId || resolveTargetInstanceId()) : null
        } else if (targetId) {
          activeInstanceId = targetId
          nextId = state.panelInstanceId === targetId ? null : targetId
        } else {
          nextId = state.panelInstanceId !== null ? null : resolveTargetInstanceId()
        }
        pendingClaimId = null
        setState({ panelInstanceId: nextId })
        if (nextId !== null && !state.hidden) {
          load()
        }
      }

      function closePanel(instanceId) {
        if (typeof instanceId === 'string' && instanceId && state.panelInstanceId !== instanceId) return
        if (state.panelInstanceId !== null) {
          pendingClaimId = null
          setState({ panelInstanceId: null })
        }
      }

      function setShortcutKeys(nextKeys) {
        var cur = state.shortcutKeys
        var cycle = (nextKeys && nextKeys.cycle) || ''
        var panel = (nextKeys && nextKeys.panel) || ''
        if (cur.cycle === cycle && cur.panel === panel) return
        setState({ shortcutKeys: { cycle: cycle, panel: panel } })
      }

      function bumpServices() {
        setState({ servicesVersion: state.servicesVersion + 1 })
      }

      function dispose() {
        if (flashTimer) {
          clearTimeout(flashTimer)
          flashTimer = null
        }
        mountedInstances = []
        instanceGetters = {}
        activeInstanceId = null
        pendingClaimId = null
      }

      return {
        getSnapshot: getSnapshot,
        subscribe: subscribe,
        allocateInstanceId: allocateInstanceId,
        registerInstance: registerInstance,
        setActiveInstance: setActiveInstance,
        isPanelOpenFor: isPanelOpenFor,
        load: load,
        patch: patch,
        cyclePreset: cyclePreset,
        togglePanel: togglePanel,
        closePanel: closePanel,
        setShortcutKeys: setShortcutKeys,
        bumpServices: bumpServices,
        dispose: dispose,
      }
    }

    function useStoreValue(react, source, readFn) {
      var subscribe = react.useCallback(
        function (onChange) {
          return source && typeof source.subscribe === 'function' ? source.subscribe(onChange) : function () {}
        },
        [source],
      )
      if (typeof react.useSyncExternalStore === 'function') {
        return react.useSyncExternalStore(subscribe, readFn, readFn)
      }
      var pair = react.useState(readFn)
      react.useEffect(
        function () {
          pair[1](readFn())
          if (!source || typeof source.subscribe !== 'function') return undefined
          return source.subscribe(function () {
            pair[1](readFn())
          })
        },
        [source],
      )
      return pair[0]
    }

    function useLocaleLabels(react, localeRef) {
      var locale = localeRef && localeRef.current
      var activeLocale = useStoreValue(react, locale, function () {
        return readLocaleFromRef(localeRef)
      })
      return pickLabels(activeLocale)
    }

    function useSessionModelAutoState(
      react,
      sessionId,
      modelDirectoriesRef,
      sessionsRef,
      servicesVersion,
      isOpen,
      storeData,
    ) {
      var useMemo = typeof react.useMemo === 'function' ? react.useMemo : function (fn) { return fn() }
      var dirResult = useMemo(
        function () {
          if (!sessionId) return { dir: null, isSubagent: false }
          var sessions = sessionsRef && sessionsRef.current
          if (sessions && typeof sessions.subagentAddress === 'function') {
            try {
              if (sessions.subagentAddress(sessionId) !== undefined) {
                return { dir: null, isSubagent: true }
              }
            } catch {
              return { dir: null, isSubagent: false }
            }
          }
          var md = modelDirectoriesRef && modelDirectoriesRef.current
          if (!md || typeof md.directoryFor !== 'function') {
            return { dir: null, isSubagent: false }
          }
          try {
            return { dir: md.directoryFor(sessionId) || null, isSubagent: false }
          } catch {
            return { dir: null, isSubagent: false }
          }
        },
        [sessionId, servicesVersion, isOpen, storeData],
      )

      var dirStore = dirResult.dir && dirResult.dir.store ? dirResult.dir.store : null
      var dirSnap = useStoreValue(react, dirStore, function () {
        return dirStore && typeof dirStore.getSnapshot === 'function' ? dirStore.getSnapshot() : null
      })

      var loadedDirRef = react.useRef ? react.useRef(null) : { current: null }
      var dirStatus = dirSnap && dirSnap.status
      react.useEffect(
        function () {
          if (!isOpen) {
            loadedDirRef.current = null
            return
          }
          if (dirResult.isSubagent || !dirResult.dir) return
          if (typeof dirResult.dir.available === 'function') {
            try {
              if (!dirResult.dir.available()) return
            } catch {
              return
            }
          }
          if (dirStatus === 'idle' && typeof dirResult.dir.load === 'function' && loadedDirRef.current !== dirResult.dir) {
            loadedDirRef.current = dirResult.dir
            try {
              Promise.resolve(dirResult.dir.load()).catch(function () {})
            } catch {
              // Ignore sync directory load failures
            }
          }
        },
        [isOpen, dirResult.dir, dirResult.isSubagent, dirStatus],
      )

      return useMemo(
        function () {
          var dir = dirResult.dir
          if (dirResult.isSubagent || !dir || !dirSnap || !dirSnap.current) {
            return { supported: false, isAuto: false, toggle: null }
          }
          if (typeof dir.available === 'function') {
            try {
              if (!dir.available()) return { supported: false, isAuto: false, toggle: null }
            } catch {
              return { supported: false, isAuto: false, toggle: null }
            }
          }
          var current = dirSnap.current
          var groups = Array.isArray(dirSnap.groups) ? dirSnap.groups : []
          var modelInfo = null
          for (var i = 0; i < groups.length; i++) {
            var g = groups[i]
            if (!g || g.id !== current.provider || !Array.isArray(g.models)) continue
            for (var j = 0; j < g.models.length; j++) {
              if (g.models[j] && g.models[j].id === current.model) {
                modelInfo = g.models[j]
                break
              }
            }
            if (modelInfo) break
          }
          var efforts = modelInfo && modelInfo.reasoning && modelInfo.reasoning.efforts
          var hasAuto = false
          var concreteIds = []
          if (Array.isArray(efforts)) {
            for (var k = 0; k < efforts.length; k++) {
              var e = efforts[k]
              var id = typeof e === 'string' ? e : e && e.id
              if (typeof id !== 'string' || id.trim() === '') continue
              if (id.toLowerCase() === 'auto') {
                hasAuto = true
              } else {
                concreteIds.push(id)
              }
            }
          }
          if (!hasAuto || concreteIds.length === 0 || typeof dir.select !== 'function') {
            return { supported: false, isAuto: false, toggle: null }
          }
          var rawDef = modelInfo.reasoning && modelInfo.reasoning.defaultEffort
          var origDefault =
            typeof rawDef === 'string' && rawDef !== '' && rawDef.toLowerCase() !== 'auto' ? rawDef : undefined
          var fallbackEffort = origDefault
          if (fallbackEffort === undefined) {
            var preferred = ['medium', 'high', 'low']
            for (var p = 0; p < preferred.length; p++) {
              for (var c = 0; c < concreteIds.length; c++) {
                if (concreteIds[c].toLowerCase() === preferred[p]) {
                  fallbackEffort = concreteIds[c]
                  break
                }
              }
              if (fallbackEffort !== undefined) break
            }
            if (fallbackEffort === undefined) fallbackEffort = concreteIds[0]
          }
          var effectiveEffort = current.reasoningEffort !== undefined ? current.reasoningEffort : rawDef
          var isAuto = typeof effectiveEffort === 'string' && effectiveEffort.toLowerCase() === 'auto'
          return {
            supported: true,
            isAuto: isAuto,
            toggle: function () {
              var nextSelection = isAuto
                ? { provider: current.provider, model: current.model, reasoningEffort: fallbackEffort }
                : { provider: current.provider, model: current.model, reasoningEffort: 'auto' }
              return Promise.resolve(dir.select(nextSelection)).catch(function () {})
            },
          }
        },
        [dirResult, dirSnap],
      )
    }

    function createKeycap(h, text, key) {
      return h(
        'kbd',
        {
          key: key,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            padding: '1px 5px',
            fontSize: '10px',
            lineHeight: 1.4,
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            borderRadius: '4px',
            border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.35))',
            background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.08))',
            color: 'var(--dsw-alias-label-secondary, inherit)',
          },
        },
        text,
      )
    }

    function createDashboardCard(react, localeRef, sharedStore) {
      var h = react.createElement
      var store = sharedStore || createStore()

      return function AutoThinkingCard() {
        var t = useLocaleLabels(react, localeRef)
        var snap = useStoreValue(react, store, store.getSnapshot)

        react.useEffect(function () {
          if (!snap.data && !snap.hidden && !snap.loading) {
            store.load()
          }
        }, [])

        if (snap.hidden) return null

        var data = snap.data
        var busy = snap.busy
        var note = snap.note
        var keys = snap.shortcutKeys || { cycle: '', panel: '' }

        var statCell = function (label, value, key, hint) {
          return h(
            'div',
            {
              key: key,
              style: {
                padding: '10px 12px',
                borderRadius: '10px',
                border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.28))',
                background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.06))',
                display: 'flex',
                flexDirection: 'column',
                gap: '4px',
                minWidth: 0,
              },
            },
            h(
              'div',
              {
                style: {
                  fontSize: '12px',
                  color: 'var(--dsw-alias-label-tertiary, rgba(127,127,127,0.85))',
                },
              },
              label,
            ),
            h(
              'div',
              {
                style: {
                  fontSize: '18px',
                  fontWeight: 600,
                  lineHeight: 1.25,
                  color: 'var(--dsw-alias-label-primary, inherit)',
                  fontVariantNumeric: 'tabular-nums',
                },
              },
              value,
            ),
            hint
              ? h(
                  'div',
                  {
                    style: {
                      fontSize: '11px',
                      color: 'var(--dsw-alias-label-tertiary, rgba(127,127,127,0.75))',
                    },
                  },
                  hint,
                )
              : null,
          )
        }

        var toggleRow = function (label, hint, checked, onToggle, key) {
          return h(
            'label',
            {
              key: key,
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                padding: '10px 0',
                borderTop: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.25))',
                cursor: busy ? 'default' : 'pointer',
              },
            },
            h(
              'div',
              { style: { minWidth: 0 } },
              h('div', { style: { fontSize: '13px', fontWeight: 500 } }, label),
              h(
                'div',
                {
                  style: {
                    fontSize: '12px',
                    color: 'var(--dsw-alias-label-tertiary, rgba(127,127,127,0.8))',
                    marginTop: '2px',
                  },
                },
                hint,
              ),
            ),
            h('input', {
              type: 'checkbox',
              checked: Boolean(checked),
              disabled: busy,
              onChange: function (ev) {
                onToggle(Boolean(ev.target.checked))
              },
              style: { width: '16px', height: '16px', flex: 'none', cursor: busy ? 'default' : 'pointer' },
            }),
          )
        }

        if (!data) {
          return h(
            'div',
            {
              style: {
                padding: '12px 0',
                fontSize: '13px',
                color: 'var(--dsw-alias-label-tertiary, rgba(127,127,127,0.8))',
              },
            },
            note || t.loading,
          )
        }

        var cfg = data.config || {}
        var autoLabel = (cfg && cfg.autoLabel) || 'Auto'
        var dataSnap = data.snapshot || {}
        var stats = dataSnap.stats || {}
        var tel = dataSnap.telemetry || {}
        var recent = Array.isArray(stats.recent) ? stats.recent.slice(-5).reverse() : []
        var providers = Array.isArray(data.providers) ? data.providers : []
        var currentPreset = cfg.preset || 'balanced'

        return h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '12px', paddingTop: '8px' } },
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: '8px 14px',
                fontSize: '12px',
                color: 'var(--dsw-alias-label-tertiary, rgba(127,127,127,0.85))',
              },
            },
            h('span', null, 'v' + (data.version || '3.2.0')),
            h('span', null, t.modeLabel + ': ' + (data.mode || 'inactive')),
            h('span', null, t.providersLabel + ': ' + (providers.length > 0 ? providers.join(', ') : t.noProviders)),
          ),
          keys.cycle || keys.panel
            ? h(
                'div',
                {
                  style: {
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: '8px 12px',
                    fontSize: '12px',
                    color: 'var(--dsw-alias-label-tertiary, rgba(127,127,127,0.85))',
                  },
                },
                h('span', null, t.shortcutHintTitle + ':'),
                keys.cycle
                  ? h(
                      'span',
                      { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                      t.shortcutCycleShort,
                      createKeycap(h, keys.cycle, 'cycle-key'),
                    )
                  : null,
                keys.panel
                  ? h(
                      'span',
                      { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                      t.shortcutPanelShort,
                      createKeycap(h, keys.panel, 'panel-key'),
                    )
                  : null,
              )
            : null,
          h(
            'div',
            {
              style: {
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: '8px',
              },
            },
            statCell(t.statTurns, formatInt(stats.total), 'turns'),
            statCell(t.statLocks, formatInt(stats.cacheProtected), 'locks'),
            statCell(
              t.statHitRate,
              formatPct(tel.observedCacheHitRate, tel.totalSamples, t.noSamples),
              'hitRate',
              tel.totalSamples > 0 ? formatInt(tel.totalCachedTokens) + ' / ' + formatInt(tel.totalInputTokens) : null,
            ),
            statCell(t.statEscalations, formatInt(stats.escalations), 'escalations'),
          ),
          tel.estimatedSavedReasoningTokens > 0
            ? h(
                'div',
                {
                  style: {
                    fontSize: '12px',
                    color: 'var(--dsw-alias-label-tertiary, rgba(127,127,127,0.85))',
                  },
                },
                t.estSaved + ': ~' + formatInt(tel.estimatedSavedReasoningTokens) + ' (' + t.estSavedHint + ')',
              )
            : null,
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
                paddingTop: '10px',
                borderTop: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.25))',
              },
            },
            h('div', { style: { fontSize: '13px', fontWeight: 500 } }, t.presetTitle),
            h(
              'div',
              { style: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px' } },
              PRESET_KEYS.map(function (key) {
                var active = currentPreset === key
                return h(
                  'button',
                  {
                    key: key,
                    type: 'button',
                    disabled: busy,
                    'aria-pressed': active,
                    onClick: function () {
                      store.patch({ preset: key }, t.saved)
                    },
                    style: {
                      appearance: 'none',
                      font: 'inherit',
                      fontSize: '13px',
                      fontWeight: active ? 600 : 400,
                      padding: '7px 10px',
                      borderRadius: '8px',
                      cursor: busy ? 'default' : 'pointer',
                      border: active
                        ? '1px solid var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary, #1d4ed8))'
                        : '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.35))',
                      background: active
                        ? 'var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary, #1d4ed8))'
                        : 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.06))',
                      color: active
                        ? 'var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base, #ffffff))'
                        : 'var(--dsw-alias-label-primary, inherit)',
                    },
                  },
                  presetLabel(t, key),
                )
              }),
            ),
          ),
          h(
            'div',
            null,
            toggleRow(
              t.lockToggle,
              t.lockHint,
              cfg.lockAfterFirstTurn !== false,
              function (val) {
                store.patch({ lockAfterFirstTurn: val }, t.saved)
              },
              'lock',
            ),
            toggleRow(
              t.auditToggle,
              t.auditHint,
              Boolean(cfg.auditLog),
              function (val) {
                store.patch({ auditLog: val }, t.saved)
              },
              'audit',
            ),
          ),
          h(
            'div',
            {
              style: {
                paddingTop: '10px',
                borderTop: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.25))',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
              },
            },
            h('div', { style: { fontSize: '13px', fontWeight: 500 } }, t.recentTitle),
            recent.length === 0
              ? h(
                  'div',
                  {
                    style: {
                      fontSize: '12px',
                      color: 'var(--dsw-alias-label-tertiary, rgba(127,127,127,0.8))',
                    },
                  },
                  t.noTraces,
                )
              : h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                  recent.map(function (item, idx) {
                    return h(
                      'div',
                      {
                        key: String(item.ts || idx) + ':' + idx,
                        style: {
                          fontSize: '12px',
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                          padding: '5px 8px',
                          borderRadius: '6px',
                          background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.06))',
                          color: 'var(--dsw-alias-label-secondary, inherit)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        },
                      },
                      (item.model || 'model') + ': ' + autoLabel + ' -> ' + (item.to || 'default') + ' [' + (item.reason || '') + ']',
                    )
                  }),
                ),
          ),
          h(
            'div',
            {
              style: {
                paddingTop: '10px',
                borderTop: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.25))',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                justifyContent: 'flex-end',
              },
            },
            h(
              'span',
              {
                role: 'status',
                style: {
                  marginRight: 'auto',
                  fontSize: '12px',
                  color: 'var(--dsw-alias-label-tertiary, rgba(127,127,127,0.85))',
                },
              },
              note,
            ),
            h(
              'button',
              {
                type: 'button',
                disabled: busy,
                onClick: function () {
                  store.load()
                },
                style: {
                  appearance: 'none',
                  font: 'inherit',
                  fontSize: '12px',
                  padding: '5px 12px',
                  borderRadius: '8px',
                  cursor: busy ? 'default' : 'pointer',
                  border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.35))',
                  background: 'none',
                  color: 'var(--dsw-alias-label-secondary, inherit)',
                },
              },
              t.refresh,
            ),
            h(
              'button',
              {
                type: 'button',
                disabled: busy,
                onClick: function () {
                  store.patch({ action: 'clearSessions' }, t.cleared)
                },
                style: {
                  appearance: 'none',
                  font: 'inherit',
                  fontSize: '12px',
                  padding: '5px 12px',
                  borderRadius: '8px',
                  cursor: busy ? 'default' : 'pointer',
                  border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.35))',
                  background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.08))',
                  color: 'var(--dsw-alias-label-primary, inherit)',
                },
              },
              t.clearSessions,
            ),
          ),
        )
      }
    }

    function createQuickButton(react, localeRef, sharedStore, modelDirectoriesRef, sessionsRef, reactDom) {
      var h = react.createElement
      var store = sharedStore || createStore()

      return function AutoThinkingQuickControl(props) {
        var t = useLocaleLabels(react, localeRef)
        var snap = useStoreValue(react, store, store.getSnapshot)
        var instanceIdRef = react.useRef ? react.useRef(null) : { current: null }
        if (!instanceIdRef.current) {
          instanceIdRef.current =
            typeof store.allocateInstanceId === 'function' ? store.allocateInstanceId() : 'at-inst-default'
        }
        var instanceId = instanceIdRef.current
        var containerRef = react.useRef ? react.useRef(null) : { current: null }
        var triggerRef = react.useRef ? react.useRef(null) : { current: null }
        var dialogRef = react.useRef ? react.useRef(null) : { current: null }
        var prevFocusRef = react.useRef ? react.useRef(null) : { current: null }
        var wasOpenRef = react.useRef ? react.useRef(false) : { current: false }
        var didFocusDialogRef = react.useRef ? react.useRef(false) : { current: false }
        var skipRestoreFocusRef = react.useRef ? react.useRef(false) : { current: false }
        var posTickPair = react.useState(0)
        var setPosTick = posTickPair[1]

        var isOpen =
          typeof store.isPanelOpenFor === 'function'
            ? store.isPanelOpenFor(instanceId, snap)
            : Boolean(snap.panelInstanceId && snap.panelInstanceId === instanceId)

        var sessionAuto = useSessionModelAutoState(
          react,
          props && props.sessionId,
          modelDirectoriesRef,
          sessionsRef,
          snap.servicesVersion,
          isOpen,
          snap.data,
        )

        react.useEffect(
          function () {
            if (typeof store.registerInstance !== 'function') return undefined
            return store.registerInstance(instanceId, function () {
              return containerRef.current
            })
          },
          [instanceId],
        )

        react.useEffect(
          function () {
            if (isOpen) {
              if (!wasOpenRef.current) {
                wasOpenRef.current = true
                skipRestoreFocusRef.current = false
                prevFocusRef.current = typeof document !== 'undefined' ? document.activeElement || null : null
              }
              if (!didFocusDialogRef.current && dialogRef.current) {
                didFocusDialogRef.current = true
                safeFocus(dialogRef.current)
              }
            } else if (wasOpenRef.current) {
              wasOpenRef.current = false
              didFocusDialogRef.current = false
              var prev = prevFocusRef.current
              var skipRestore = skipRestoreFocusRef.current
              prevFocusRef.current = null
              skipRestoreFocusRef.current = false
              if (!skipRestore) safeFocus(prev)
            }
            return undefined
          },
          [isOpen],
        )

        react.useEffect(
          function () {
            if (!isOpen) return undefined
            if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
              return undefined
            }
            var initRafId = window.requestAnimationFrame(function () {
              initRafId = null
              setPosTick(function (n) { return n + 1 })
            })
            return function () {
              if (initRafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
                window.cancelAnimationFrame(initRafId)
                initRafId = null
              }
            }
          },
          [isOpen, Boolean(snap.data), sessionAuto.supported],
        )

        react.useEffect(
          function () {
            if (!isOpen) return undefined
            if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined

            var onDocMouseDown = function (ev) {
              var target = ev && ev.target
              if (target && (isInsideNode(containerRef.current, target) || isInsideNode(dialogRef.current, target))) {
                return
              }
              skipRestoreFocusRef.current = true
              store.closePanel(instanceId)
            }

            var onDocKeyDown = function (ev) {
              if (!ev || ev.isComposing || ev.ctrlKey || ev.metaKey || ev.altKey || ev.repeat) return
              var key = String(ev.key || '')
              if (key === 'Escape') {
                if (typeof ev.preventDefault === 'function') ev.preventDefault()
                store.closePanel(instanceId)
                return
              }
              if (isEditableTarget(ev.target) && !isInsideNode(dialogRef.current, ev.target)) {
                if (key.length === 1) {
                  skipRestoreFocusRef.current = true
                  store.closePanel(instanceId)
                }
                return
              }
              var presetKey = null
              if (!ev.shiftKey) {
                if (key === '1') presetKey = 'fast'
                else if (key === '2') presetKey = 'balanced'
                else if (key === '3') presetKey = 'deep'
              }
              if (presetKey) {
                if (!store.getSnapshot().busy) {
                  if (typeof ev.preventDefault === 'function') ev.preventDefault()
                  store.patch({ preset: presetKey }, t.saved)
                  store.closePanel(instanceId)
                }
              } else if (key === 'r' || key === 'R') {
                if (!store.getSnapshot().busy) {
                  if (typeof ev.preventDefault === 'function') ev.preventDefault()
                  store.patch({ action: 'clearSessions' }, t.cleared)
                  store.closePanel(instanceId)
                }
              }
            }

            var rafId = null
            var hasRaf = typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
            var onViewportChange = function (ev) {
              if (ev && ev.type === 'scroll' && ev.target && isInsideNode(dialogRef.current, ev.target)) {
                return
              }
              if (hasRaf) {
                if (rafId !== null) return
                rafId = window.requestAnimationFrame(function () {
                  rafId = null
                  setPosTick(function (n) { return n + 1 })
                })
                return
              }
              setPosTick(function (n) { return n + 1 })
            }

            document.addEventListener('mousedown', onDocMouseDown, true)
            document.addEventListener('keydown', onDocKeyDown, true)
            var hasWinEvents = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
            if (hasWinEvents) {
              window.addEventListener('resize', onViewportChange, true)
              window.addEventListener('scroll', onViewportChange, true)
            }
            return function () {
              if (rafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
                window.cancelAnimationFrame(rafId)
                rafId = null
              }
              document.removeEventListener('mousedown', onDocMouseDown, true)
              document.removeEventListener('keydown', onDocKeyDown, true)
              if (hasWinEvents && typeof window.removeEventListener === 'function') {
                window.removeEventListener('resize', onViewportChange, true)
                window.removeEventListener('scroll', onViewportChange, true)
              }
            }
          },
          [isOpen, instanceId, t.saved, t.cleared],
        )

        if (snap.hidden) return null
        if (!snap.data && !isOpen) return null

        var cfg = (snap.data && snap.data.config) || {}
        var autoLabel = (cfg && cfg.autoLabel) || 'Auto'
        var dataSnap = (snap.data && snap.data.snapshot) || {}
        var stats = dataSnap.stats || {}
        var tel = dataSnap.telemetry || {}
        var recent = Array.isArray(stats.recent) ? stats.recent : []
        var latest = recent.length > 0 ? recent[recent.length - 1] : null
        var currentPreset = cfg.preset || 'balanced'
        var lockOn = cfg.lockAfterFirstTurn !== false
        var keys = snap.shortcutKeys || { cycle: '', panel: '' }

        var tooltipParts = [t.quickLabel + ': ' + presetLabel(t, currentPreset)]
        if (sessionAuto.supported) {
          tooltipParts.push(sessionAuto.isAuto ? t.autoActiveDot : t.autoInactiveDot)
        }
        if (keys.cycle) tooltipParts.push(t.shortcutCycleShort + ' ' + keys.cycle)
        if (keys.panel) tooltipParts.push(t.shortcutPanelShort + ' ' + keys.panel)

        var dotColor = sessionAuto.isAuto
          ? 'var(--dsw-alias-state-success-primary, #22c55e)'
          : 'var(--dsw-alias-label-tertiary, rgba(127,127,127,0.55))'

        var canPortal = Boolean(
          reactDom &&
            typeof reactDom.createPortal === 'function' &&
            typeof document !== 'undefined' &&
            document.body,
        )
        var posStyle = isOpen ? computePopoverPosition(triggerRef.current, dialogRef.current, canPortal) : null
        var shouldPortal = Boolean(isOpen && canPortal && posStyle && posStyle.position === 'fixed')

        var popover = isOpen
          ? h(
              'div',
              {
                ref: dialogRef,
                role: 'dialog',
                tabIndex: -1,
                'aria-label': t.title,
                style: Object.assign(
                  {
                    zIndex: 1100,
                    boxSizing: 'border-box',
                    width: 'min(286px, calc(100vw - 24px))',
                    padding: '12px',
                    borderRadius: '12px',
                    border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.35))',
                    background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1, #2c2c2e))',
                    color: 'var(--dsw-alias-label-primary, inherit)',
                    boxShadow: 'var(--dsw-elevation-prominent, 0 8px 28px rgba(0,0,0,0.28))',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                    outline: 'none',
                  },
                  posStyle,
                ),
              },
              // Header
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
                h('div', { style: { fontSize: '12px', fontWeight: 600 } }, t.quickLabel),
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: '4px' } },
                  keys.cycle ? createKeycap(h, keys.cycle, 'hdr-cycle') : null,
                  keys.panel ? createKeycap(h, keys.panel, 'hdr-panel') : null,
                  h(
                    'button',
                    {
                      type: 'button',
                      'aria-label': t.close,
                      onMouseDown: function (ev) {
                        if (ev && typeof ev.preventDefault === 'function') ev.preventDefault()
                      },
                      onClick: function () {
                        store.closePanel(instanceId)
                      },
                      style: {
                        appearance: 'none',
                        border: 0,
                        background: 'none',
                        color: 'var(--dsw-alias-label-tertiary, inherit)',
                        cursor: 'pointer',
                        fontSize: '14px',
                        lineHeight: 1,
                        padding: '2px 4px',
                      },
                    },
                    '×',
                  ),
                ),
              ),
              !snap.data
                ? h(
                    'div',
                    {
                      style: {
                        fontSize: '12px',
                        color: 'var(--dsw-alias-label-tertiary, rgba(127,127,127,0.85))',
                      },
                    },
                    snap.note || t.loading,
                  )
                : h(
                    react.Fragment || 'div',
                    null,
                    // 1. 3-tier preset switcher
                    h(
                      'div',
                      { style: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '6px' } },
                      PRESET_KEYS.map(function (key, idx) {
                        var active = currentPreset === key
                        return h(
                          'button',
                          {
                            key: key,
                            type: 'button',
                            disabled: snap.busy,
                            'aria-pressed': active,
                            onMouseDown: function (ev) {
                              if (ev && typeof ev.preventDefault === 'function') ev.preventDefault()
                            },
                            onClick: function () {
                              store.patch({ preset: key }, t.saved)
                            },
                            style: {
                              appearance: 'none',
                              font: 'inherit',
                              fontSize: '12px',
                              fontWeight: active ? 600 : 400,
                              padding: '6px 6px',
                              borderRadius: '8px',
                              cursor: snap.busy ? 'default' : 'pointer',
                              border: active
                                ? '1px solid var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary, #1d4ed8))'
                                : '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.35))',
                              background: active
                                ? 'var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary, #1d4ed8))'
                                : 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.06))',
                              color: active
                                ? 'var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base, #ffffff))'
                                : 'var(--dsw-alias-label-primary, inherit)',
                              whiteSpace: 'nowrap',
                            },
                          },
                          String(idx + 1) + ' ' + presetLabel(t, key),
                        )
                      }),
                    ),
                    // 2. Session one-click Auto toggle (hidden cleanly if unavailable or subagent)
                    sessionAuto.supported
                      ? h(
                          'button',
                          {
                            type: 'button',
                            title: t.sessionAutoHint,
                            'aria-pressed': sessionAuto.isAuto,
                            onMouseDown: function (ev) {
                              if (ev && typeof ev.preventDefault === 'function') ev.preventDefault()
                            },
                            onClick: function () {
                              if (sessionAuto.toggle) sessionAuto.toggle()
                            },
                            style: {
                              appearance: 'none',
                              font: 'inherit',
                              fontSize: '12px',
                              fontWeight: 500,
                              padding: '6px 10px',
                              borderRadius: '8px',
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: '6px',
                              border: sessionAuto.isAuto
                                ? '1px solid var(--dsw-alias-state-success-primary, #22c55e)'
                                : '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.35))',
                              background: sessionAuto.isAuto
                                ? 'rgba(34,197,94,0.14)'
                                : 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.06))',
                              color: 'var(--dsw-alias-label-primary, inherit)',
                            },
                          },
                          h('span', {
                            style: {
                              width: '7px',
                              height: '7px',
                              borderRadius: '999px',
                              background: dotColor,
                              display: 'inline-block',
                            },
                          }),
                          sessionAuto.isAuto ? t.disableAutoSession : t.enableAutoSession,
                        )
                      : null,
                    // 3. Turn-1 lock toggle + clear locks
                    h(
                      'div',
                      { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' } },
                      h(
                        'button',
                        {
                          type: 'button',
                          disabled: snap.busy,
                          'aria-pressed': lockOn,
                          onMouseDown: function (ev) {
                            if (ev && typeof ev.preventDefault === 'function') ev.preventDefault()
                          },
                          onClick: function () {
                            store.patch({ lockAfterFirstTurn: !lockOn }, t.saved)
                          },
                          style: {
                            appearance: 'none',
                            font: 'inherit',
                            fontSize: '11px',
                            padding: '5px 8px',
                            borderRadius: '8px',
                            cursor: snap.busy ? 'default' : 'pointer',
                            border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.35))',
                            background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.06))',
                            color: 'var(--dsw-alias-label-primary, inherit)',
                            whiteSpace: 'nowrap',
                          },
                        },
                        lockOn ? t.lockShortOn : t.lockShortOff,
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          disabled: snap.busy,
                          onMouseDown: function (ev) {
                            if (ev && typeof ev.preventDefault === 'function') ev.preventDefault()
                          },
                          onClick: function () {
                            store.patch({ action: 'clearSessions' }, t.cleared)
                          },
                          style: {
                            appearance: 'none',
                            font: 'inherit',
                            fontSize: '11px',
                            padding: '5px 8px',
                            borderRadius: '8px',
                            cursor: snap.busy ? 'default' : 'pointer',
                            border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.35))',
                            background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.06))',
                            color: 'var(--dsw-alias-label-primary, inherit)',
                            whiteSpace: 'nowrap',
                          },
                        },
                        t.resetSessionShort,
                      ),
                    ),
                    // 4. Single-line mini live telemetry
                    h(
                      'div',
                      {
                        style: {
                          fontSize: '11px',
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                          color: 'var(--dsw-alias-label-tertiary, rgba(127,127,127,0.9))',
                          paddingTop: '6px',
                          borderTop: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.22))',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        },
                      },
                      t.miniTurns +
                        ' ' +
                        formatInt(stats.total) +
                        ' · ' +
                        t.miniHit +
                        ' ' +
                        formatPct(tel.observedCacheHitRate, tel.totalSamples, '--') +
                        (latest ? ' · ' + t.miniLast + ' ' + autoLabel + ' → ' + (latest.to || 'default') : ''),
                    ),
                    // Hints / status line
                    h(
                      'div',
                      {
                        role: 'status',
                        style: {
                          fontSize: '10px',
                          color: 'var(--dsw-alias-label-tertiary, rgba(127,127,127,0.75))',
                          display: 'flex',
                          justifyContent: 'space-between',
                          gap: '8px',
                        },
                      },
                      h('span', null, snap.note || t.popoverHints),
                    ),
                  ),
            )
          : null

        var containerNode = h(
          'div',
          {
            ref: containerRef,
            onFocus: function () {
              if (typeof store.setActiveInstance === 'function') store.setActiveInstance(instanceId)
            },
            style: { position: 'relative', display: 'inline-flex', alignItems: 'center' },
          },
          shouldPortal ? null : popover,
          h(
            'button',
            {
              ref: triggerRef,
              type: 'button',
              'aria-expanded': isOpen,
              'aria-haspopup': 'dialog',
              'aria-label': tooltipParts.join(' | '),
              title: tooltipParts.join(' | '),
              onMouseDown: function (ev) {
                if (typeof store.setActiveInstance === 'function') store.setActiveInstance(instanceId)
                if (ev && typeof ev.preventDefault === 'function') ev.preventDefault()
              },
              onClick: function () {
                store.togglePanel(instanceId)
              },
              style: {
                appearance: 'none',
                font: 'inherit',
                fontSize: '12px',
                fontWeight: 500,
                lineHeight: 1.2,
                padding: '4px 9px',
                borderRadius: '999px',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                whiteSpace: 'nowrap',
                border: snap.flashing
                  ? '1px solid var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary, #1d4ed8))'
                  : isOpen
                    ? '1px solid var(--dsw-alias-label-primary, #38bdf8)'
                    : '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.32))',
                background: snap.flashing
                  ? 'var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary, #1d4ed8))'
                  : isOpen
                    ? 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.14))'
                    : 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.06))',
                color: snap.flashing
                  ? 'var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base, #ffffff))'
                  : 'var(--dsw-alias-label-secondary, inherit)',
                transition: 'border-color .15s, background .15s, color .15s',
              },
            },
            sessionAuto.supported
              ? h('span', {
                  'aria-hidden': 'true',
                  style: {
                    width: '6px',
                    height: '6px',
                    borderRadius: '999px',
                    background: dotColor,
                    flex: 'none',
                  },
                })
              : null,
            h('span', null, presetLabel(t, currentPreset)),
          ),
        )
        return h(react.Fragment || 'div', null, containerNode, shouldPortal ? reactDom.createPortal(popover, document.body) : null)
      }
    }

    function filterDefaultsForHost(shortcuts, rawDefaults) {
      var defaults = {}
      var profKeys = Object.keys(rawDefaults)
      for (var i = 0; i < profKeys.length; i++) {
        defaults[profKeys[i]] = rawDefaults[profKeys[i]]
      }
      var currentProfile =
        shortcuts && shortcuts.runtime && shortcuts.platform ? shortcuts.runtime + ':' + shortcuts.platform : null
      if (currentProfile && defaults[currentProfile] && typeof shortcuts.describeBinding === 'function') {
        try {
          var desc = shortcuts.describeBinding(defaults[currentProfile])
          if (!desc || desc.issue !== null || (Array.isArray(desc.conflicts) && desc.conflicts.length > 0)) {
            delete defaults[currentProfile]
          }
        } catch {
          delete defaults[currentProfile]
        }
      }
      return defaults
    }

    function buildShortcutCommands(shortcuts, localeRef, sharedStore) {
      var cycleDefaults = filterDefaultsForHost(shortcuts, {
        'desktop:macos': { code: 'KeyE', modifiers: ['primary', 'shift'] },
        'desktop:windows': { code: 'KeyE', modifiers: ['primary', 'shift'] },
        'desktop:linux': { code: 'KeyE', modifiers: ['primary', 'shift'] },
        'web:macos': { code: 'KeyE', modifiers: ['primary', 'alt'] },
        'web:windows': { code: 'KeyE', modifiers: ['primary', 'alt'] },
        // NOTE: web:linux intentionally omitted to satisfy DSH isWebBindingAllowed.
      })

      var panelDefaults = filterDefaultsForHost(shortcuts, {
        'desktop:macos': { code: 'KeyY', modifiers: ['primary', 'shift'] },
        'desktop:windows': { code: 'KeyY', modifiers: ['primary', 'shift'] },
        // NOTE: desktop:linux intentionally omitted because DSH bindingIssue rejects Ctrl+Shift+KeyY on Linux as 'reserved'.
        // NOTE: web:linux intentionally omitted to satisfy DSH isWebBindingAllowed.
        'web:macos': { code: 'KeyY', modifiers: ['primary', 'alt'] },
        'web:windows': { code: 'KeyY', modifiers: ['primary', 'alt'] },
      })

      return [
        {
          id: SHORTCUT_IDS.cycle,
          label: function () {
            return pickLabels(readLocaleFromRef(localeRef)).shortcutCycleLabel
          },
          aliases: ['auto thinking', 'cycle preset', 'thinking preset', '切换思考预设'],
          defaults: cycleDefaults,
          regions: ['page', 'editable'],
          modals: [],
          resolve: function () {
            if (sharedStore.getSnapshot().hidden) return { status: 'pass' }
            return {
              status: 'handled',
              run: function () {
                var t = pickLabels(readLocaleFromRef(localeRef))
                sharedStore.cyclePreset(function (nextKey) {
                  return presetLabel(t, nextKey)
                })
              },
            }
          },
        },
        {
          id: SHORTCUT_IDS.panel,
          label: function () {
            return pickLabels(readLocaleFromRef(localeRef)).shortcutPanelLabel
          },
          aliases: ['auto thinking', 'quick panel', 'thinking panel', '思考快捷面板'],
          defaults: panelDefaults,
          regions: ['page', 'editable'],
          modals: [],
          resolve: function () {
            if (sharedStore.getSnapshot().hidden) return { status: 'pass' }
            return {
              status: 'handled',
              run: function () {
                sharedStore.togglePanel()
              },
            }
          },
        },
      ]
    }

    function apply(ctx) {
      if (!ctx || typeof ctx.inject !== 'function') return
      var sharedStore = createStore()
      var localeRef = { current: null }
      var modelDirectoriesRef = { current: null }
      var sessionsRef = { current: null }
      var hasDedicatedSessions = false
      var probeTimer = null

      if (typeof ctx.effect === 'function') {
        ctx.effect(
          function () {
            probeTimer = setInterval(function () {
              if (!sharedStore.getSnapshot().hidden) {
                sharedStore.load()
              }
            }, PROBE_INTERVAL_MS)
            if (probeTimer && typeof probeTimer.unref === 'function') probeTimer.unref()
            return function () {
              if (probeTimer) {
                clearInterval(probeTimer)
                probeTimer = null
              }
              sharedStore.dispose()
            }
          },
          'dsh-auto-thinking: shared store & probe timer',
        )
      }

      // Immediate non-blocking loopback probe (NEVER delays synchronous slot registration).
      sharedStore.load()

      ctx.inject(['locale'], function (scope) {
        localeRef.current = scope.locale
        sharedStore.bumpServices()
        if (typeof scope.effect === 'function') {
          scope.effect(
            function () {
              return function () {
                localeRef.current = null
                sharedStore.bumpServices()
              }
            },
            'dsh-auto-thinking: locale handle',
          )
        }
      })

      ctx.inject(['sessions'], function (scope) {
        if (!scope || !scope.sessions) return
        hasDedicatedSessions = true
        sessionsRef.current = scope.sessions
        sharedStore.bumpServices()
        if (typeof scope.effect === 'function') {
          scope.effect(
            function () {
              return function () {
                hasDedicatedSessions = false
                sessionsRef.current = null
                sharedStore.bumpServices()
              }
            },
            'dsh-auto-thinking: sessions handle',
          )
        }
      })

      ctx.inject(['modelDirectories'], function (scope) {
        modelDirectoriesRef.current = scope.modelDirectories
        if (!hasDedicatedSessions) {
          var fallbackSessions =
            scope.sessions || (typeof scope.get === 'function' ? scope.get('sessions') : null) || null
          if (fallbackSessions) sessionsRef.current = fallbackSessions
        }
        sharedStore.bumpServices()
        if (typeof scope.effect === 'function') {
          scope.effect(
            function () {
              return function () {
                modelDirectoriesRef.current = null
                if (!hasDedicatedSessions) sessionsRef.current = null
                sharedStore.bumpServices()
              }
            },
            'dsh-auto-thinking: modelDirectories handle',
          )
        }
      })

      ctx.inject(['slots'], function (scope) {
        var react
        try {
          react = require('react')
        } catch {
          return
        }
        var reactDom = null
        try {
          reactDom = require('react-dom')
        } catch {
          reactDom = null
        }
        if (!scope || !scope.slots || typeof scope.slots.inject !== 'function') return
        var Card = createDashboardCard(react, localeRef, sharedStore)
        var QuickButton = createQuickButton(react, localeRef, sharedStore, modelDirectoriesRef, sessionsRef, reactDom)
        try {
          scope.slots.inject('plugins.bundle.config', function* () {
            yield scope.slots.register({ name: 'plugins.bundle.config', key: 'dsh-auto-thinking' }, Card)
          })
          scope.slots.inject('conversation.input.right', function* () {
            yield scope.slots.register(
              {
                name: 'conversation.input.right',
                id: 'dsh-auto-thinking-quick',
                order: 50,
                label: function () {
                  return pickLabels(readLocaleFromRef(localeRef)).quickLabel
                },
              },
              QuickButton,
            )
          })
        } catch {
          // Stand down silently on incompatible host
        }
      })

      ctx.inject(['shortcuts'], function (scope) {
        var shortcuts = scope && scope.shortcuts
        if (!shortcuts || typeof shortcuts.register !== 'function') return
        var registerAll = function () {
          var disposers = []
          var syncKeys = function () {
            sharedStore.setShortcutKeys(readShortcutHints(shortcuts))
          }
          var commands = buildShortcutCommands(shortcuts, localeRef, sharedStore)
          for (var i = 0; i < commands.length; i++) {
            try {
              var off = shortcuts.register(commands[i])
              if (typeof off === 'function') disposers.push(off)
            } catch {
              try {
                var fallbackCmd = Object.assign({}, commands[i], { defaults: {} })
                var fallbackOff = shortcuts.register(fallbackCmd)
                if (typeof fallbackOff === 'function') disposers.push(fallbackOff)
              } catch {
                // Stand down silently if host rejects even an unbound command
              }
            }
          }
          syncKeys()
          if (shortcuts.catalog && typeof shortcuts.catalog.subscribe === 'function') {
            disposers.push(shortcuts.catalog.subscribe(syncKeys))
          }
          return function () {
            for (var j = disposers.length - 1; j >= 0; j--) {
              try {
                disposers[j]()
              } catch {
                // ignore disposer errors
              }
            }
            sharedStore.setShortcutKeys({ cycle: '', panel: '' })
          }
        }
        if (typeof scope.effect === 'function') {
          scope.effect(registerAll, 'dsh-auto-thinking: keyboard shortcuts')
        } else {
          registerAll()
        }
      })
    }

    exports.apply = apply
    exports.inject = []
    exports.__card = {
      createDashboardCard: createDashboardCard,
      createQuickButton: createQuickButton,
      createStore: createStore,
      pickLabels: pickLabels,
      SHORTCUT_IDS: SHORTCUT_IDS,
      buildShortcutCommands: buildShortcutCommands,
      formatShortcutKeys: formatShortcutKeys,
    }
    return module.exports
  },
})
