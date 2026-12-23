// Browser half of dsh-auto-thinking v3.2.1 — zero-build, zero-dependency plugin-page telemetry
// and troubleshooting card. Uses DSH's lazy-CJS module protocol (`window.__ModuleLoader__.load`),
// host `react`, and native `var(--dsw-alias-...)` theme variables. Stands down silently when
// `dsh-auto-thinking/api` returns 401/403/404 or is unreachable (headless / non-loopback /
// unauthenticated / disabled).
window.__ModuleLoader__.load({
  id: 'dsh-auto-thinking',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    var API_PATH = 'dsh-auto-thinking/api'
    var PROBE_INTERVAL_MS = 30000

    var TEXT = {
      zh: {
        loading: '加载中…',
        refresh: '刷新',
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
        lockToggle: '首轮锁档保缓存',
        lockHint: 'Turn 1 选档后锁定后续轮次，避免跨桶切档炸 KV 缓存',
        auditToggle: '审计日志（5MB 轮转）',
        auditHint: '默认关闭，开启后写入 ~/.dsh/kv-router-dsh.log',
        clearSessions: '清空会话锁档',
        cleared: '已清空会话锁档记忆',
        saved: '已保存',
        saveFailed: '保存失败',
        recentTitle: '最近 5 条路由轨迹',
        noTraces: '暂无路由记录',
      },
      en: {
        loading: 'Loading…',
        refresh: 'Refresh',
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
        lockToggle: 'Lock after Turn 1',
        lockHint: 'Keep effort locked across turns to avoid KV bucket invalidation',
        auditToggle: 'Audit log (5 MB rotation)',
        auditHint: 'Off by default; writes to ~/.dsh/kv-router-dsh.log when enabled',
        clearSessions: 'Clear Session Locks',
        cleared: 'Session locks cleared',
        saved: 'Saved',
        saveFailed: 'Save failed',
        recentTitle: 'Last 5 Routing Traces',
        noTraces: 'No routing traces yet',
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

    function isHiddenStatus(status) {
      return status === 401 || status === 403 || status === 404
    }

    function createStore(fetchFn) {
      var doFetch = typeof fetchFn === 'function' ? fetchFn : function () { return fetch.apply(null, arguments) }
      var listeners = new Set()
      var state = {
        data: null,
        loading: false,
        busy: false,
        note: '',
        hidden: false,
        servicesVersion: 0,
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

      function load() {
        setState({ loading: true })
        return Promise.resolve()
          .then(function () {
            return doFetch(API_PATH)
          })
          .then(function (res) {
            if (!res || isHiddenStatus(res.status)) {
              setState({ hidden: true, loading: false })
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
            setState({ hidden: true, loading: false })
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
              setState({ hidden: true, busy: false })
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

      function bumpServices() {
        setState({ servicesVersion: state.servicesVersion + 1 })
      }

      return {
        getSnapshot: getSnapshot,
        subscribe: subscribe,
        load: load,
        patch: patch,
        bumpServices: bumpServices,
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

    function createDashboardCard(react, localeRef, sharedStore) {
      var h = react.createElement
      var store = sharedStore || createStore()

      return function AutoThinkingCard() {
        var t = useLocaleLabels(react, localeRef)
        var snap = useStoreValue(react, store, store.getSnapshot)

        react.useEffect(function () {
          if (!store.getSnapshot().loading) {
            store.load()
          }
          var timer = setInterval(function () {
            var cur = store.getSnapshot()
            if (!cur.hidden && !cur.loading) {
              store.load()
            }
          }, PROBE_INTERVAL_MS)
          if (timer && typeof timer.unref === 'function') timer.unref()
          return function () {
            clearInterval(timer)
          }
        }, [])

        if (snap.hidden) return null

        var data = snap.data
        var busy = snap.busy
        var note = snap.note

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
            h('span', null, 'v' + (data.version || '3.2.1')),
            h('span', null, t.modeLabel + ': ' + (data.mode || 'inactive')),
            h('span', null, t.providersLabel + ': ' + (providers.length > 0 ? providers.join(', ') : t.noProviders)),
          ),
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

    function apply(ctx) {
      if (!ctx || typeof ctx.inject !== 'function') return
      var sharedStore = createStore()
      var localeRef = { current: null }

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

      ctx.inject(['slots'], function (scope) {
        var react
        try {
          react = require('react')
        } catch {
          return
        }
        if (!scope || !scope.slots || typeof scope.slots.inject !== 'function') return
        var Card = createDashboardCard(react, localeRef, sharedStore)
        try {
          scope.slots.inject('plugins.bundle.config', function* () {
            yield scope.slots.register({ name: 'plugins.bundle.config', key: 'dsh-auto-thinking' }, Card)
          })
        } catch {
          // Stand down silently on incompatible host
        }
      })
    }

    exports.apply = apply
    exports.inject = []
    exports.__card = {
      createDashboardCard: createDashboardCard,
      createStore: createStore,
      pickLabels: pickLabels,
    }
    return module.exports
  },
})
