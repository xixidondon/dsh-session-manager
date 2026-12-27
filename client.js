// Browser half of the DSH session manager.
//
// Hand-written in the lazy-CJS bundle protocol (window.__ModuleLoader__.load
// with a factory returning cordis-plugin exports), so there is no build step
// and no import from dsh client packages: react comes from the host's module
// loader, exactly as @liustack/modsearch does.
//
// It contributes one sidebar-foot button and one shell overlay that lists
// every session with backup / delete / restore actions, talking to the host
// half over /session-manager/* on the same origin.
window.__ModuleLoader__.load({
  id: '@local/dsh-session-manager',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    var API = '/session-manager';
    var ID = 'session-manager';
    var NS = 'session-manager';

    var TEXT = {
      zh: {
        button: '会话管理',
        title: '会话管理',
        subtitle: '查看、备份、删除与恢复本机全部会话',
        all: '全部',
        active: '活跃',
        archived: '已归档',
        search: '按标题、路径或 ID 搜索…',
        loading: '加载中…',
        empty: '没有匹配的会话',
        refresh: '刷新',
        backup: '备份',
        restore: '恢复',
        del: '删除',
        delConfirm: '删除会把会话移到备份目录，之后可以恢复。确定删除？',
        backed: '已备份到',
        deleted: '已删除，备份保留在',
        restored: '已恢复',
        liveBlocked: '该会话当前已激活/正在桌面端打开，已停止删除。请先关闭或切换到其他会话后再删除。',
        backups: '备份',
        close: '关闭',
        failed: '操作失败',
        untitled: '（无标题）',
        total: '共',
        sessions: '个会话',
        archivedFlag: '已归档',
        pinnedFlag: '置顶',
      },
      en: {
        button: 'Sessions',
        title: 'Session manager',
        subtitle: 'Browse, back up, delete and restore every session on this machine',
        all: 'All',
        active: 'Active',
        archived: 'Archived',
        search: 'Search by title, path or id…',
        loading: 'Loading…',
        empty: 'No matching sessions',
        refresh: 'Refresh',
        backup: 'Back up',
        restore: 'Restore',
        del: 'Delete',
        delConfirm:
          'Delete moves the session into a backup directory and it can be restored later. Delete it?',
        backed: 'Backed up to',
        deleted: 'Deleted; backup kept at',
        restored: 'Restored',
        liveBlocked:
          'This session is currently active/opened in DSH. Deletion was stopped; close or switch away from it first.',
        backups: 'Backups',
        close: 'Close',
        failed: 'Failed',
        untitled: '(untitled)',
        total: 'of',
        sessions: 'sessions',
        archivedFlag: 'archived',
        pinnedFlag: 'pinned',
      },
    };

    var lang =
      typeof navigator !== 'undefined' && /^zh/i.test(navigator.language || '') ? 'zh' : 'en';
    var t = TEXT[lang];

    // ---- small helpers -----------------------------------------------------

    function fmtDate(ms) {
      if (!ms) return '';
      var d = new Date(ms);
      var pad = function (n) {
        return n < 10 ? '0' + n : '' + n;
      };
      return (
        d.getFullYear() +
        '-' +
        pad(d.getMonth() + 1) +
        '-' +
        pad(d.getDate()) +
        ' ' +
        pad(d.getHours()) +
        ':' +
        pad(d.getMinutes())
      );
    }

    function fmtSize(bytes) {
      if (!bytes) return '0 B';
      if (bytes < 1024) return bytes + ' B';
      if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
      return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    }

    function api(path, body) {
      var init = body
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
        : undefined;
      return fetch(API + path, init).then(function (r) {
        return r.json().then(function (payload) {
          if (!r.ok) {
            var error = new Error(payload.error || r.statusText);
            error.code = payload.code || '';
            throw error;
          }
          return payload;
        });
      });
    }

    // ---- styles ------------------------------------------------------------

    var S = {
      panel: {
        position: 'fixed',
        inset: '0',
        zIndex: 900,
        background: 'rgba(0,0,0,0.32)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
      },
      dialog: {
        width: 'min(980px, 100%)',
        height: 'min(760px, 100%)',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--dsw-alias-bg-layer-1, #fff)',
        color: 'var(--dsw-alias-label-primary, #111)',
        border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.35))',
        borderRadius: '14px',
        overflow: 'hidden',
        boxShadow: '0 24px 60px rgba(0,0,0,0.28)',
      },
      header: {
        display: 'flex',
        alignItems: 'flex-start',
        gap: '12px',
        padding: '16px 18px 12px',
        borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.25))',
      },
      title: { fontSize: '15px', fontWeight: 600 },
      subtitle: {
        fontSize: '12px',
        color: 'var(--dsw-alias-label-tertiary, rgba(127,127,127,0.9))',
        marginTop: '2px',
      },
      iconBtn: {
        appearance: 'none',
        border: 0,
        background: 'none',
        color: 'inherit',
        cursor: 'pointer',
        fontSize: '18px',
        lineHeight: 1,
        padding: '4px 6px',
        borderRadius: '8px',
      },
      toolbar: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        padding: '10px 18px',
        borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.2))',
      },
      tab: function (on) {
        return {
          appearance: 'none',
          border: '1px solid ' + (on ? 'var(--dsw-alias-border-l2, rgba(127,127,127,0.5))' : 'transparent'),
          background: on ? 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.10))' : 'none',
          color: 'inherit',
          font: 'inherit',
          fontSize: '13px',
          padding: '5px 10px',
          borderRadius: '8px',
          cursor: 'pointer',
        };
      },
      input: {
        flex: 1,
        minWidth: 0,
        font: 'inherit',
        fontSize: '13px',
        padding: '7px 10px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.35))',
        background: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.06))',
        color: 'inherit',
      },
      btn: {
        appearance: 'none',
        border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.35))',
        background: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.08))',
        color: 'inherit',
        font: 'inherit',
        fontSize: '12px',
        padding: '4px 9px',
        borderRadius: '7px',
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      },
      danger: {
        borderColor: 'rgba(220,80,80,0.5)',
        color: '#d9534f',
      },
      list: { flex: 1, overflow: 'auto', padding: '6px 0' },
      row: {
        display: 'grid',
        gridTemplateColumns: '1fr auto',
        gap: '10px',
        alignItems: 'center',
        padding: '10px 18px',
        borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.12))',
      },
      rowTitle: {
        fontSize: '13px',
        fontWeight: 500,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      rowMeta: {
        fontSize: '11.5px',
        color: 'var(--dsw-alias-label-tertiary, rgba(127,127,127,0.95))',
        marginTop: '3px',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      tag: {
        display: 'inline-block',
        fontSize: '10.5px',
        padding: '1px 6px',
        borderRadius: '999px',
        marginLeft: '6px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.35))',
        color: 'var(--dsw-alias-label-tertiary, rgba(127,127,127,1))',
      },
      note: {
        padding: '8px 18px',
        fontSize: '12px',
        color: 'var(--dsw-alias-label-tertiary, rgba(127,127,127,1))',
        borderTop: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.2))',
      },
    };

    // ---- the browser -------------------------------------------------------

    function SessionBrowser(react, ctx) {
      var h = react.createElement;

      return function SessionBrowserPanel() {
        var state = react.useState(false);
        var open = state[0];
        var setOpen = state[1];

        var filterState = react.useState('all');
        var filter = filterState[0];
        var setFilter = filterState[1];

        var queryState = react.useState('');
        var query = queryState[0];
        var setQuery = queryState[1];

        var listState = react.useState(null);
        var sessions = listState[0];
        var setSessions = listState[1];

        var backupState = react.useState(null);
        var backups = backupState[0];
        var setBackups = backupState[1];

        var noteState = react.useState('');
        var note = noteState[0];
        var setNote = noteState[1];

        var busyState = react.useState(false);
        var busy = busyState[0];
        var setBusy = busyState[1];

        var load = function () {
          setBusy(true);
          return api('/sessions')
            .then(function (payload) {
              setSessions(payload.sessions || []);
              return api('/backups').then(function (b) {
                setBackups(b.backups || []);
              });
            })
            .catch(function (error) {
              setNote(t.failed + ': ' + error.message);
            })
            .then(function () {
              setBusy(false);
            });
        };

        react.useEffect(
          function () {
            if (open) load();
          },
          [open],
        );

        react.useEffect(
          function () {
            if (!open) return undefined;
            var onKey = function (event) {
              if (event.key === 'Escape') setOpen(false);
            };
            window.addEventListener('keydown', onKey);
            return function () {
              window.removeEventListener('keydown', onKey);
            };
          },
          [open],
        );

        if (!open) {
          return h(
            'button',
            {
              type: 'button',
              title: t.title,
              onClick: function () {
                setOpen(true);
              },
              style: S.iconBtn,
            },
            h('span', { style: { fontSize: '15px' } }, '\u2261'),
          );
        }

        var visible = (sessions || []).filter(function (s) {
          if (filter === 'archived' && !s.archived) return false;
          if (filter === 'active' && s.archived) return false;
          if (!query) return true;
          var needle = query.toLowerCase();
          return (
            (s.title || '').toLowerCase().indexOf(needle) >= 0 ||
            (s.cwd || '').toLowerCase().indexOf(needle) >= 0 ||
            s.id.toLowerCase().indexOf(needle) >= 0
          );
        });

        // DSH keeps its own session list in this client, and it is fed by the
        // host catalog — removing files on disk does not notify it. After a
        // mutation, ask the host to re-read its catalog so the sidebar drops or
        // re-adds the row without a page reload. The host half is the authority
        // on disk; this only nudges the list.
        var syncHost = function () {
          var sessions = ctx && ctx.sessions;
          if (!sessions || typeof sessions.refresh !== 'function') return;
          try {
            var pending = sessions.refresh();
            if (pending && typeof pending.catch === 'function') pending.catch(function () {});
          } catch (error) {
            console.warn('[session-manager] host session refresh failed: ' + error);
          }
        };

        var act = function (kind, payload) {
          setBusy(true);
          setNote('');
          var path = kind === 'delete' ? '/delete' : kind === 'backup' ? '/backup' : '/restore';
          return api(path, payload)
            .then(function (result) {
              if (kind === 'delete') setNote(t.deleted + ' ' + result.backupDir);
              else if (kind === 'backup') setNote(t.backed + ' ' + result.backupDir);
              else setNote(t.restored + ' ' + result.id);
              if (kind !== 'backup') syncHost();
              return load();
            })
            .catch(function (error) {
              if (kind === 'delete' && error && error.code === 'SESSION_LIVE') setNote(t.liveBlocked);
              else setNote(t.failed + ': ' + error.message);
            })
            .then(function () {
              setBusy(false);
            });
        };

        var row = function (s) {
          return h(
            'div',
            { key: s.id, style: S.row },
            h(
              'div',
              { style: { minWidth: 0 } },
              h(
                'div',
                { style: S.rowTitle },
                s.title || t.untitled,
                s.archived ? h('span', { style: S.tag }, t.archivedFlag) : null,
                s.pinned ? h('span', { style: S.tag }, t.pinnedFlag) : null,
              ),
              h(
                'div',
                { style: S.rowMeta },
                fmtDate(s.lastPromptAt || s.createdAt) +
                  '  ·  ' +
                  (s.cwd || '') +
                  '  ·  ' +
                  fmtSize(s.size) +
                  '  ·  ' +
                  s.id.slice(0, 18),
              ),
            ),
            h(
              'div',
              { style: { display: 'flex', gap: '6px' } },
              h(
                'button',
                {
                  type: 'button',
                  style: S.btn,
                  disabled: busy,
                  onClick: function () {
                    act('backup', { id: s.id });
                  },
                },
                t.backup,
              ),
              h(
                'button',
                {
                  type: 'button',
                  style: Object.assign({}, S.btn, S.danger),
                  disabled: busy,
                  onClick: function () {
                    if (window.confirm(t.delConfirm)) act('delete', { id: s.id });
                  },
                },
                t.del,
              ),
            ),
          );
        };

        var backupRow = function (b) {
          return h(
            'div',
            { key: b.backup, style: S.row },
            h(
              'div',
              { style: { minWidth: 0 } },
              h(
                'div',
                { style: S.rowTitle },
                (b.manifest && b.manifest.title) || (b.manifest ? b.manifest.id : b.backup),
              ),
              h(
                'div',
                { style: S.rowMeta },
                (b.manifest && b.manifest.title ? (b.manifest.id ? b.manifest.id + '  ·  ' : '') : '') +
                  fmtDate(b.manifest && b.manifest.backedUpAt ? Date.parse(b.manifest.backedUpAt) : 0) +
                  '  ·  ' +
                  (b.manifest && b.manifest.originalDir ? b.manifest.originalDir : ''),
              ),
            ),
            h(
              'button',
              {
                type: 'button',
                style: S.btn,
                disabled: busy,
                onClick: function () {
                  act('restore', { backup: b.backup });
                },
              },
              t.restore,
            ),
          );
        };

        var tabs = ['all', 'active', 'archived'];
        var tabLabels = { all: t.all, active: t.active, archived: t.archived };

        var body;
        if (filter === 'backups') {
          body = backups
            ? backups.length
              ? backups.map(backupRow)
              : h('div', { style: S.note }, t.empty)
            : h('div', { style: S.note }, t.loading);
        } else {
          body = sessions
            ? visible.length
              ? visible.map(row)
              : h('div', { style: S.note }, t.empty)
            : h('div', { style: S.note }, t.loading);
        }

        return h(
          'div',
          {
            style: S.panel,
            onClick: function (event) {
              if (event.target === event.currentTarget) setOpen(false);
            },
          },
          h(
            'div',
            { style: S.dialog, onClick: function (event) { event.stopPropagation(); } },
            h(
              'div',
              { style: S.header },
              h(
                'div',
                { style: { flex: 1, minWidth: 0 } },
                h('div', { style: S.title }, t.title),
                h('div', { style: S.subtitle }, t.subtitle),
              ),
              h(
                'button',
                {
                  type: 'button',
                  style: S.iconBtn,
                  title: t.close,
                  onClick: function () {
                    setOpen(false);
                  },
                },
                '\u00d7',
              ),
            ),
            h(
              'div',
              { style: S.toolbar },
              tabs
                .map(function (key) {
                  return h(
                    'button',
                    {
                      key: key,
                      type: 'button',
                      style: S.tab(filter === key),
                      onClick: function () {
                        setFilter(key);
                      },
                    },
                    tabLabels[key],
                  );
                })
                .concat([
                  h(
                    'button',
                    {
                      key: 'backups',
                      type: 'button',
                      style: S.tab(filter === 'backups'),
                      onClick: function () {
                        setFilter('backups');
                      },
                    },
                    t.backups + (backups ? ' (' + backups.length + ')' : ''),
                  ),
                  h('input', {
                    key: 'q',
                    style: S.input,
                    placeholder: t.search,
                    value: query,
                    onChange: function (event) {
                      setQuery(event.target.value);
                    },
                  }),
                  h(
                    'button',
                    {
                      key: 'refresh',
                      type: 'button',
                      style: S.btn,
                      disabled: busy,
                      onClick: function () {
                        load();
                      },
                    },
                    t.refresh,
                  ),
                ]),
            ),
            h('div', { style: S.list }, body),
            note
              ? h('div', { style: S.note }, note)
              : h(
                  'div',
                  { style: S.note },
                  (sessions ? sessions.length : 0) + ' ' + t.sessions,
                ),
          ),
        );
      };
    }

    // ---- entry -------------------------------------------------------------

    function apply(ctx) {
      var react;
      try {
        react = require('react');
      } catch (error) {
        console.error('[session-manager] react unavailable: ' + error);
        return;
      }

      var Panel = SessionBrowser(react, ctx);

      // Mount unconditionally: a probe of the host route would race the host
      // half's own registration, and a 404 is already surfaced in the panel.
      ctx.slots.inject('sidebar.footer.action', function () {
        return ctx.slots.register(
          { name: 'sidebar.footer.action', id: ID, order: 40, label: t.button },
          Panel,
        );
      });
    }

    exports.apply = apply;
    // Cordis only hands a service to the context it is declared in: without
    // 'slots' here ctx.slots is undefined inside apply and nothing registers.
    // 'sessions' is the client-side session service used to refresh the DSH
    // sidebar list after a delete or restore.
    exports.inject = ['slots', 'sessions'];
    exports.name = NS;
    return module.exports;
  },
});
