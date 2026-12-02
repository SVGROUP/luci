'use strict';
'require view';
'require form';
'require uci';
'require ui';
'require rpc';
'require fs';

var generatedPath = '/etc/nginx/conf.d/_tokenblock.conf';
var uciPath = '/etc/config/svtool_tokenblock';
var maxRulesPerDay = 32;
var weekdays = [ 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun' ];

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

function swapReversedTimes(section, section_id) {
    var startWidget = section.getUIElement(section_id, 'start_time');
    var endWidget = section.getUIElement(section_id, 'end_time');
    if (!startWidget || !endWidget)
        return;

    var start = startWidget.getValue();
    var end = endWidget.getValue();
    var timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if (timePattern.test(start) && timePattern.test(end) && start > end) {
        startWidget.setValue(end);
        endWidget.setValue(start);
    }
}

function setSaveStatus(text, isError) {
    var status = document.getElementById('svtool-tb-save-status');
    if (!status) return;
    status.textContent = text;
    status.className = isError ? 'error' : 'notice';
}

/*
 * A GridSection filter selects which sections to display; it does not clone
 * their UCI data. Older versions showed the same multi-day rule in several
 * tables, so editing Monday also changed Tuesday through Friday. Normalize
 * those legacy groups once, before creating any table/modal views. Clones are
 * kept in the pending UCI state until the user explicitly clicks Save.
 */
function splitSharedWeekdayRules() {
    uci.sections('svtool_tokenblock', 'rule').forEach(function(rule) {
        var days = L.toArray(rule.days).filter(function(day, index, list) {
            return weekdays.indexOf(day) !== -1 && list.indexOf(day) === index;
        });
        var section_id = rule['.name'];
        if (days.length <= 1)
            return;

        var clones = days.slice(1).map(function() {
            return uci.clone('svtool_tokenblock', 'rule', section_id);
        });
        uci.set('svtool_tokenblock', section_id, 'days', [ days[0] ]);
        var previous_id = section_id;
        days.slice(1).forEach(function(day, index) {
            uci.set('svtool_tokenblock', clones[index], 'days', [ day ]);
            /* Preserve the old rule group's order within each day's table. */
            uci.move('svtool_tokenblock', clones[index], previous_id, true);
            previous_id = clones[index];
        });
    });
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
              'based on weekday and time-of-day. Each weekday has its own ordered rules; the first matching rule wins. ' +
              'When no rule matches, the request is allowed.'));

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

        /* Map.save() also calls this hook when it reloads saved settings. */
        var loadMap = m.load.bind(m);
        m.load = function() {
            return loadMap().then(splitSharedWeekdayRules);
        };

        /* Each section displays independent, single-day UCI sections. */
        weekdays.forEach(function(day) {
            s = m.section(form.GridSection, 'rule', weekdayNames[day],
                _('Rules for %s. Add multiple intervals below; they are evaluated from top to bottom.').format(weekdayNames[day]));
            s.addremove = true;
            s.anonymous = true;
            s.sortable = true;
            s.nodescriptions = true;
            s.filter = function(section_id) {
                var days = L.toArray(uci.get('svtool_tokenblock', section_id, 'days'));
                return days.length === 1 && days[0] === day;
            };
            s.handleAdd = function(ev, name) {
                if (this.cfgsections().length >= maxRulesPerDay) {
                    ui.addNotification(null, E('p', _('Each weekday supports at most %d rules.').format(maxRulesPerDay)), 'error');
                    return Promise.resolve();
                }

                var configName = this.uciconfig || this.map.config;
                var section_id = this.map.data.add(configName, this.sectiontype, name);
                this.map.data.set(configName, section_id, 'days', [ day ]);
                var mapNode = this.getPreviousModalMap();
                var prevMap = mapNode ? dom.findClassInstance(mapNode) : this.map;
                prevMap.addedSection = section_id;
                return this.renderMoreOptionsModal(section_id);
            };
            s.modaltitle = function(section_id) {
                var name = uci.get('svtool_tokenblock', section_id, 'name');
                return name ? '%s — %s'.format(weekdayNames[day], _('Edit rule: ') + name)
                    : '%s — %s'.format(weekdayNames[day], _('Add rule'));
            };

            o = s.option(form.Value, 'name', _('Name'));
            o.rmempty = false;
            o.placeholder = 'evening-deny';

            o = s.option(form.Flag, 'enabled', _('Enabled'));
            o.default = '1';
            o.rmempty = false;
            o.editable = true;

            o = s.option(form.Value, 'start_time', _('Start (inclusive)'),
                _('If start is later than end, the two times are swapped within the same weekday. Equal start and end means an empty interval.'));
            o.datatype = 'time';
            o.placeholder = '18:30';
            o.rmempty = false;
            o.onchange = function(ev, section_id) {
                swapReversedTimes(this.section, section_id);
            };

            o = s.option(form.Value, 'end_time', _('End (exclusive)'),
                _('No overnight intervals are used. For example, 22:00–02:00 becomes 02:00–22:00 on this weekday only.'));
            o.datatype = 'time';
            o.placeholder = '20:30';
            o.rmempty = false;
            o.onchange = function(ev, section_id) {
                swapReversedTimes(this.section, section_id);
            };

            o = s.option(form.ListValue, 'action', _('Action'));
            o.value('allow', _('Allow'));
            o.value('deny',  _('Deny'));
            o.default = 'deny';
            o.rmempty = false;
            o.editable = true;
        });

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
                    'include /etc/nginx/conf.d/_tokenblock-day.conf;\n',
                    '\n',
                    '# inside each protected location {}, before any rewrite:\n',
                    'if ($svtool_block) { return 404; }  # Or return 403/410, as required by this host.\n'
                ]),
                E('p', {}, _('Token matching, all seven weekday maps and the final block flag are generated from LuCI. Do not duplicate their map blocks in nginx.conf. The existing conf.d/*.conf include loads both generated files exactly once. Nginx evaluates the time maps on each request. Applying settings writes the full week; the separate weekday selector is updated at 00:05 daily, with no minute-by-minute task.'))
            ]);
        };

        return m.render();
    }
});
