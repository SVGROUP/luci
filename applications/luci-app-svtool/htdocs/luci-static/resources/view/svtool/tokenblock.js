'use strict';
'require view';
'require form';
'require uci';
'require ui';
'require rpc';
'require fs';

var callApply = rpc.declare({
    object: 'luci.svtool_tokenblock',
    method: 'apply',
    expect: { '': {} }
});

var callRestart = rpc.declare({
    object: 'luci.svtool_tokenblock',
    method: 'restart',
    expect: { '': {} }
});

function appendOutput(text) {
    var outputText = document.getElementById('svtool-tb-output');
    if (!outputText) return;
    outputText.value += text + '\n';
    outputText.scrollTop = outputText.scrollHeight;
}

return view.extend({
    load: function() {
        return Promise.all([
            uci.load('svtool_tokenblock'),
            L.resolveDefault(fs.stat('/etc/nginx/conf.d/_tokenblock.conf'), null)
        ]);
    },

    handleApply: function(ev) {
        ui.showModal(_('Applying'), [
            E('p', { 'class': 'spinning' }, _('Running svtool-tokenblock-gen and reloading nginx...'))
        ]);
        return callApply().then(function(res) {
            ui.hideModal();
            var msg = _('Exit code: %d\n%s').format(res.code || 0, res.stdout || '');
            appendOutput(msg);
            ui.addNotification(null,
                E('p', _('Generator exited with code %d. See output panel for details.').format(res.code || 0)),
                (res.code === 0) ? 'info' : 'error');
        }).catch(function(err) {
            ui.hideModal();
            ui.addNotification(null, E('p', _('RPC error: %s').format(err.message || err)), 'error');
        });
    },

    handleRestart: function(ev) {
        ui.showModal(_('Restarting'), [
            E('p', { 'class': 'spinning' }, _('Restarting svtool-tokenblock service...'))
        ]);
        return callRestart().then(function(res) {
            ui.hideModal();
            var msg = _('Exit code: %d\n%s').format(res.code || 0, res.stdout || '');
            appendOutput(msg);
            ui.addNotification(null,
                E('p', _('Service restarted (exit %d).').format(res.code || 0)),
                (res.code === 0) ? 'info' : 'error');
        }).catch(function(err) {
            ui.hideModal();
            ui.addNotification(null, E('p', _('RPC error: %s').format(err.message || err)), 'error');
        });
    },

    render: function(data) {
        var confStat = data[1];

        var m = new form.Map('svtool_tokenblock',
            _('Nginx Token Block'),
            _('Block or allow requests whose <code>accessToken</code> query parameter matches a pattern, ' +
              'based on weekday and time-of-day. Rules are evaluated top-down; the first matching rule wins. ' +
              'When no rule matches, the default action applies.'));

        /* ---- global settings ---- */
        var s = m.section(form.NamedSection, 'global', 'svtool_tokenblock', _('Global Settings'));

        var o = s.option(form.Flag, 'enabled', _('Enable'),
            _('Master switch. When disabled, all requests are allowed regardless of rules.'));
        o.default = '1';
        o.rmempty = false;

        o = s.option(form.Value, 'token_pattern', _('Token pattern'),
            _('Case-insensitive substring matched against the <code>accessToken</code> query parameter. ' +
              'Example: <code>WM2012</code> will match any request containing that substring.'));
        o.default = 'WM2012';
        o.rmempty = false;

        o = s.option(form.ListValue, 'default_action', _('Default action'),
            _('Applied when no enabled rule matches the current time.'));
        o.value('allow', _('Allow'));
        o.value('deny',  _('Deny (return 404)'));
        o.default = 'allow';
        o.rmempty = false;

        /* ---- rules ---- */
        s = m.section(form.GridSection, 'rule', _('Rules'));
        s.addremove = true;
        s.anonymous = true;
        s.sortable = true;
        s.nodescriptions = true;
        s.modaltitle = function(section_id) {
            var name = uci.get('svtool_tokenblock', section_id, 'name');
            return name ? _('Edit rule: ') + name : _('Add rule');
        };

        o = s.option(form.Value, 'name', _('Name'));
        o.rmempty = false;
        o.placeholder = 'weekday-evening-deny';

        o = s.option(form.Flag, 'enabled', _('Enabled'));
        o.default = '1';
        o.rmempty = false;
        o.editable = true;

        o = s.option(form.MultiValue, 'days', _('Days of week'));
        o.value('Mon', _('Mon'));
        o.value('Tue', _('Tue'));
        o.value('Wed', _('Wed'));
        o.value('Thu', _('Thu'));
        o.value('Fri', _('Fri'));
        o.value('Sat', _('Sat'));
        o.value('Sun', _('Sun'));
        o.rmempty = false;
        o.modalonly = false;

        o = s.option(form.Value, 'start_time', _('Start (inclusive)'));
        o.datatype = 'time';
        o.placeholder = '18:30';
        o.rmempty = false;

        o = s.option(form.Value, 'end_time', _('End (exclusive)'));
        o.datatype = 'time';
        o.placeholder = '20:30';
        o.rmempty = false;

        o = s.option(form.ListValue, 'action', _('Action'));
        o.value('allow', _('Allow'));
        o.value('deny',  _('Deny'));
        o.default = 'deny';
        o.rmempty = false;
        o.editable = true;

        /* ---- status / apply panel ---- */
        var statusSection = m.section(form.TypedSection, '_status', _('Runtime'));
        statusSection.anonymous = true;
        statusSection.render = function() {
            var confPath = '/etc/nginx/conf.d/_tokenblock.conf';
            var statusHtml = confStat
                ? E('p', {}, [
                    _('Generated file present: '),
                    E('code', {}, confPath),
                    ' (', String(confStat.size), ' bytes, ',
                    new Date(confStat.mtime * 1000).toLocaleString(), ')'
                ])
                : E('p', { 'class': 'error' },
                    _('Generated file not found. Click "Apply now" to generate it for the first time.'));

            return E('div', { 'class': 'cbi-section' }, [
                E('h3', {}, _('Runtime')),
                statusHtml,
                E('p', {}, [
                    E('button', {
                        'class': 'cbi-button cbi-button-apply',
                        'click': ui.createHandlerFn(this, 'handleApply')
                    }, _('Apply now (generate + reload nginx)')),
                    ' ',
                    E('button', {
                        'class': 'cbi-button cbi-button-action',
                        'click': ui.createHandlerFn(this, 'handleRestart')
                    }, _('Restart service'))
                ]),
                E('label', { 'for': 'svtool-tb-output' }, _('Last output:')),
                E('textarea', {
                    'id': 'svtool-tb-output',
                    'readonly': 'readonly',
                    'rows': 8,
                    'style': 'width:100%;font-family:monospace;'
                }, '')
            ]);
        }.bind(this);

        /* ---- nginx integration help ---- */
        var helpSection = m.section(form.TypedSection, '_help', _('Nginx integration'));
        helpSection.anonymous = true;
        helpSection.render = function() {
            return E('div', { 'class': 'cbi-section' }, [
                E('h3', {}, _('Nginx integration')),
                E('p', {}, _('Add the following to your nginx.conf (inside the http{} block) and the appropriate location{} block:')),
                E('pre', { 'style': 'background:#f5f5f5;padding:8px;overflow:auto;' }, [
                    '# inside http {}:\n',
                    'map $arg_accessToken $svtool_bad_token {\n',
                    '    default 0;\n',
                    '    "~*WM2012" 1;   # match your token_pattern (case-insensitive)\n',
                    '}\n',
                    'include /etc/nginx/conf.d/_tokenblock.conf;  # provides $svtool_deny\n',
                    'map "$svtool_bad_token$svtool_deny" $svtool_final_404 {\n',
                    '    default 0;\n',
                    '    "11" 1;\n',
                    '}\n',
                    '\n',
                    '# inside location {} you want to protect:\n',
                    'if ($svtool_final_404) { return 404; }\n'
                ]),
                E('p', {}, _('The generator writes <code>/etc/nginx/conf.d/_tokenblock.conf</code> every minute via cron, ' +
                    'so the rule engine follows the UCI config automatically. Click "Apply now" after editing rules to avoid waiting for the next cron tick.'))
            ]);
        };

        return m.render();
    }
});
