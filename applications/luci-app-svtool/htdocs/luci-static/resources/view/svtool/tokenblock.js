'use strict';
'require view';
'require form';
'require uci';
'require ui';
'require rpc';
'require fs';

var generatedPath = '/etc/nginx/conf.d/_tokenblock.conf';
var uciPath = '/etc/config/svtool_tokenblock';

var callApply = rpc.declare({
    object: 'luci.svtool_tokenblock',
    method: 'apply',
    params: [ 'lang' ],
    expect: { '': {} }
});

var callRestart = rpc.declare({
    object: 'luci.svtool_tokenblock',
    method: 'restart',
    params: [ 'lang' ],
    expect: { '': {} }
});

var weekdayNames = {
    Mon: _('Mon'), Tue: _('Tue'), Wed: _('Wed'), Thu: _('Thu'),
    Fri: _('Fri'), Sat: _('Sat'), Sun: _('Sun')
};

function uiLanguage() {
    return document.documentElement?.lang || L.env?.lang || 'en';
}

function localizeNginxOutput(text) {
    var zh = uiLanguage().toLowerCase().replace('_', '-');
    if (zh !== 'zh' && zh !== 'zh-cn' && zh !== 'zh-hans' && zh !== 'zh-sg')
        return text;
    return String(text || '').replace(/^nginx: the configuration file .* syntax is ok$/gm,
        'nginx: 配置文件语法检查通过。').replace(/^nginx: configuration file .* test is successful$/gm,
        'nginx: 完整配置检查通过。').replace(/^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2} \[notice\].*signal process started)$/gm,
        '$1\nnginx: 已向运行中的进程发送重新加载信号。');
}

function appendOutput(text) {
    var outputText = document.getElementById('svtool-tb-output');
    if (!outputText) return;
    outputText.value += text + '\n';
    outputText.scrollTop = outputText.scrollHeight;
}

function setSaveStatus(text, isError) {
    var status = document.getElementById('svtool-tb-save-status');
    if (!status) return;
    status.textContent = text;
    status.className = isError ? 'error' : 'notice';
}

function renderGeneratedStatus(stat, content) {
    var status = document.getElementById('svtool-tb-generated-status');
    var preview = document.getElementById('svtool-tb-generated-preview');
    if (!status || !preview) return;

    if (stat) {
        status.textContent = '%s — %s bytes, %s'.format(
            generatedPath, String(stat.size),
            new Date(stat.mtime * 1000).toLocaleString());
        status.className = '';
        preview.value = content;
    } else {
        status.textContent = _('Generated file not found. Click "Apply now" to generate it for the first time.');
        status.className = 'error';
        preview.value = '';
    }
}

function refreshGeneratedStatus() {
    return Promise.all([
        L.resolveDefault(fs.stat(generatedPath), null),
        L.resolveDefault(fs.read(generatedPath), ''),
        L.resolveDefault(fs.read(uciPath), '')
    ]).then(function(result) {
        renderGeneratedStatus(result[0], result[1]);
        var snapshot = document.getElementById('svtool-tb-uci-preview');
        if (snapshot)
            snapshot.value = result[2] || _('Unable to read the saved UCI configuration.');
    });
}

return view.extend({
    load: function() {
        return Promise.all([
            uci.load('svtool_tokenblock'),
            L.resolveDefault(fs.stat(generatedPath), null),
            L.resolveDefault(fs.read(generatedPath), '')
        ]);
    },

    handleSave: function(ev) {
        return this.super('handleSave', [ev]).then(function() {
            var message = _('Configuration saved to /etc/config/svtool_tokenblock. Click "Apply now" to generate and reload Nginx.');
            setSaveStatus(message, false);
            ui.addNotification(null, E('p', {}, message), 'info');
        }, function(err) {
            var message = _('Save failed: %s').format(err.message || err);
            setSaveStatus(message, true);
            ui.addNotification(null, E('p', {}, message), 'error');
            return Promise.reject(err);
        });
    },

    handleApply: function(ev) {
        appendOutput('[%s] %s'.format(new Date().toLocaleString(), _('Apply now clicked')));
        ui.showModal(_('Applying'), [
            E('p', { 'class': 'spinning' }, _('Running svtool-tokenblock-gen and reloading nginx...'))
        ]);
        return callApply(uiLanguage()).then(function(res) {
            ui.hideModal();
            var code = Number(res.code) || 0;
            var msg = _('Exit code: %d\n%s').format(code, localizeNginxOutput(res.stdout));
            appendOutput(msg);
            if (code === 0) {
                return refreshGeneratedStatus().then(function() {
                    var message = _('Apply completed successfully. The generated file time and read-only preview below have been refreshed. If the generated result is unchanged, the generator skips the file rewrite and Nginx reload.');
                    appendOutput(message);
                    ui.addNotification(null, E('p', {}, message), 'info');
                });
            }
            ui.addNotification(null,
                E('p', _('Generator exited with code %d. See output panel for details.').format(code)),
                'error');
        }).catch(function(err) {
            ui.hideModal();
            ui.addNotification(null, E('p', _('RPC error: %s').format(err.message || err)), 'error');
        });
    },

    handleRestart: function(ev) {
        ui.showModal(_('Restarting'), [
            E('p', { 'class': 'spinning' }, _('Restarting svtool-tokenblock service...'))
        ]);
        return callRestart(uiLanguage()).then(function(res) {
            ui.hideModal();
            var code = Number(res.code) || 0;
            var msg = _('Exit code: %d\n%s').format(code, localizeNginxOutput(res.stdout));
            appendOutput(msg);
            return refreshGeneratedStatus().then(function() {
                ui.addNotification(null,
                    E('p', _('Service restarted (exit %d).').format(code)),
                    (code === 0) ? 'info' : 'error');
            });
        }).catch(function(err) {
            ui.hideModal();
            ui.addNotification(null, E('p', _('RPC error: %s').format(err.message || err)), 'error');
        });
    },

    render: function(data) {
        var confStat = data[1];
        var confContent = data[2] || '';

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
              'Regular-expression characters are treated literally. Example: <code>WM2012</code> will match any request containing that substring. ' +
              'The generator also emits the generic <code>$svtool_block</code> flag; each host decides whether to return 404, 403 or another response.'));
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
        var ruleSection = s;
        s.cloneOptions = function(srcSection, destSection) {
            /* GridSection normally filters this table-only field out of the modal. */
            var daysOption = srcSection.children.find(function(option) {
                return option.option === 'days';
            });
            if (daysOption && srcSection === this)
                daysOption.modalonly = null;
            form.TableSection.prototype.cloneOptions.call(this, srcSection, destSection);
            if (daysOption && srcSection === this)
                daysOption.modalonly = false;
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
        o.textvalue = function(section_id) {
            var days = L.toArray(uci.get('svtool_tokenblock', section_id, 'days'));
            return days.map(function(day) { return weekdayNames[day] || day; }).join('、');
        };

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
            return E('div', { 'class': 'cbi-section' }, [
                E('h3', {}, _('Runtime')),
                E('p', { 'id': 'svtool-tb-save-status', 'class': 'notice' },
                    _('After saving, click "Apply now" below. Saving writes UCI settings; Apply now generates the Nginx file and reloads Nginx when needed.')),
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
                E('h4', {}, _('Generated Nginx configuration')),
                E('p', { 'id': 'svtool-tb-generated-status', 'class': confStat ? '' : 'error' }, confStat
                    ? '%s — %s bytes, %s'.format(generatedPath, String(confStat.size),
                        new Date(confStat.mtime * 1000).toLocaleString())
                    : _('Generated file not found. Click "Apply now" to generate it for the first time.')),
                E('details', {}, [
                    E('summary', {}, _('View generated file (read-only)')),
                    E('textarea', {
                        'id': 'svtool-tb-generated-preview',
                        'readonly': 'readonly',
                        'rows': 14,
                        'style': 'width:100%;font-family:monospace;white-space:pre;'
                    }, confContent)
                ]),
                E('details', {}, [
                    E('summary', {}, _('View saved UCI configuration (read-only)')),
                    E('textarea', {
                        'id': 'svtool-tb-uci-preview',
                        'readonly': 'readonly',
                        'rows': 12,
                        'style': 'width:100%;font-family:monospace;white-space:pre;'
                    })
                ]),
                E('p', { 'class': 'notice' },
                    _('The file time does not change when Apply now produces exactly the same content; the output explicitly reports this case below.')),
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
                E('p', {}, _('Ensure the generated file is loaded inside http{}, then add the following to each protected location{} block before any rewrite:')),
                E('pre', { 'style': 'background:#f5f5f5;padding:8px;overflow:auto;' }, [
                    '# inside http {}, only when conf.d/*.conf is not already included:\n',
                    'include /etc/nginx/conf.d/_tokenblock.conf;\n',
                    '\n',
                    '# inside each protected location {}, before any rewrite:\n',
                    'if ($svtool_block) { return 404; }  # Or return 403/410, as required by this host.\n'
                ]),
                E('p', {}, _('Token matching, time maps and the final block flag are all generated from LuCI. Do not duplicate their map blocks in nginx.conf. Nginx evaluates the generated time maps on each request. The file is regenerated when settings are applied and at 00:05 daily for the new weekday; there is no minute-by-minute task.'))
            ]);
        };

        return m.render();
    }
});
