'use strict';

/* Execute the shipped aliddns view with real LuCI form/uci/ui classes and a DOM. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const appDir = path.resolve(__dirname, '..');
const resourcesDir = path.resolve(appDir, '../../modules/luci-base/htdocs/luci-static/resources');
const copy = value => JSON.parse(JSON.stringify(value));

function section(sid, type, index, values = {}) {
    return {
        '.name': sid, '.type': type, '.anonymous': false, '.index': index,
        ...values
    };
}

function initialConfiguration() {
    return {
        aliddns: {
            settings: section('settings', 'global', 0, {
                AccessKeyId: 'test-access-key',
                AccessKeySecret: 'test-secret-key',
                TTL: '600',
                DnsServer: 'dns23.hichina.com',
                UrlName: ':45678/sv/mail',
                CronStart: '0'
            }),
            domain1: section('domain1', 'domain', 1, {
                Subdomain: '404',
                Domain: 'svsoft.fun',
                Iptype: 'A',
                LegacyOption: 'preserve-me'
            }),
            domain2: section('domain2', 'domain', 2, {
                Subdomain: '207',
                Domain: 'efdata.fun',
                Iptype: 'AAAA'
            })
        }
    };
}

function createRuntime() {
    /* linkedom is already shipped with the local OpenClaw test host. */
    const { parseHTML } = require('/usr/lib/node_modules/openclaw/node_modules/linkedom');
    const { window, document } = parseHTML('<html lang="en"><body><main id="maincontent"></main></body></html>');
    Object.assign(window, {
        setTimeout, clearTimeout, setInterval, clearInterval,
        requestAnimationFrame: callback => callback(),
        getComputedStyle: () => ({ getPropertyValue: () => '' })
    });
    /* linkedom has a read-only select.value getter; implement the browser setter. */
    const selectPrototype = window.HTMLSelectElement?.prototype;
    const selectValueDescriptor = selectPrototype &&
        Object.getOwnPropertyDescriptor(selectPrototype, 'value');
    if (selectValueDescriptor && !selectValueDescriptor.set) {
        Object.defineProperty(selectPrototype, 'value', {
            configurable: true,
            get() {
                for (const option of this.options)
                    if (option.selected)
                        return option.value;
                /* HTML selects default to the first option when none is marked selected. */
                return !this.multiple && this.options.length ? this.options[0].value : '';
            },
            set(value) {
                for (const option of this.options)
                    option.selected = (option.value === String(value));
            }
        });
    }
    class TestDOMParser extends window.DOMParser {
        parseFromString(source, type) {
            /* linkedom parses full documents here; LuCI only needs a fragment body. */
            if (type === 'text/html' && /^\s*</.test(source) &&
                !/^\s*(?:<!doctype|<html)/i.test(source)) {
                const body = document.createElement('div');
                body.innerHTML = source;
                return { body };
            }
            return super.parseFromString(source, type);
        }
    }
    const context = vm.createContext({
        window, document, console, Intl, Date, Math, JSON, Promise,
        setTimeout, clearTimeout, setInterval, clearInterval,
        DOMParser: TestDOMParser, CustomEvent: window.CustomEvent,
        Node: window.Node, XMLHttpRequest: function() {}, navigator: {}
    });
    vm.runInContext(fs.readFileSync(path.join(resourcesDir, 'luci.js'), 'utf8'), context,
        { filename: 'luci.js' });
    vm.runInContext(`String.prototype.format = String.prototype.format || function(...args) {
        let index = 0;
        const escapeHTML = value => String(value).replace(/[&<>\"]/g, ch => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;'
        })[ch]);
        return this.replace(/%(?:0(\\d+))?([sdxh])/g, (match, width, type) => {
            const value = args[index++];
            const text = type === 'x' ? Math.floor(value).toString(16)
                : type === 'h' ? escapeHTML(value) : String(value);
            return width ? text.padStart(Number(width), '0') : text;
        });
    };`, context);
    const LuCI = window.LuCI;
    context.L = LuCI.prototype;
    context.E = context.L.dom.create.bind(context.L.dom);
    context._ = value => value;
    /* cbi.js supplies these globals to ui.js in the browser. */
    context.findParent = (node, selector) => context.L.dom.parent(node, selector);
    context.matchesElem = (node, selector) => context.L.dom.matches(node, selector);
    context.isElem = node => context.L.dom.elem(node);
    Object.assign(LuCI.prototype.env, { lang: 'en' });

    const modules = {
        baseclass: LuCI.prototype.Class, dom: LuCI.prototype.dom,
        request: LuCI.prototype.Request, poll: LuCI.prototype.Poll,
        session: {
            getLocalData: () => null, setLocalData: () => null,
            getSessionToken: () => 'test', isLoggedIn: () => true
        },
        view: LuCI.prototype.view
    };
    const disk = initialConfiguration();
    const writes = [];
    const execs = [];
    let nextID = 100;

    const rpc = {
        declare(spec) {
            return function(...args) {
                const request = {};
                (spec.params || []).forEach((name, index) => { request[name] = args[index]; });
                let result = 0;

                if (spec.object === 'session' && spec.method === 'access')
                    result = true;
                else if (spec.object === 'uci' && spec.method === 'get')
                    result = { values: copy(disk[request.config] || {}) };
                else if (spec.object === 'uci' && spec.method === 'add') {
                    const sid = request.name || `cfg${nextID++}`;
                    const sections = disk[request.config];
                    sections[sid] = {
                        ...copy(request.values), '.name': sid, '.type': request.type,
                        '.anonymous': !request.name,
                        '.index': Math.max(-1, ...Object.values(sections).map(item => item['.index'])) + 1
                    };
                    result = { section: sid };
                }
                else if (spec.object === 'uci' && spec.method === 'set')
                    Object.assign(disk[request.config][request.section], copy(request.values));
                else if (spec.object === 'uci' && spec.method === 'delete') {
                    if (request.options)
                        request.options.forEach(option => delete disk[request.config][request.section][option]);
                    else
                        delete disk[request.config][request.section];
                }
                else if (spec.object === 'uci' && spec.method === 'order')
                    request.sections.forEach((sid, index) => {
                        if (disk[request.config][sid])
                            disk[request.config][sid]['.index'] = index;
                    });
                else
                    throw new Error(`Unexpected RPC ${spec.object}.${spec.method}`);

                if ([ 'add', 'set', 'delete', 'order' ].includes(spec.method))
                    writes.push({ method: spec.method, ...copy(request) });

                if (spec.expect) {
                    const key = Object.keys(spec.expect)[0];
                    if (key)
                        result = result && Object.prototype.hasOwnProperty.call(result, key)
                            ? result[key] : copy(spec.expect[key]);
                    else if (result == null || typeof result !== typeof spec.expect[key])
                        result = copy(spec.expect[key]);
                }
                return Promise.resolve(result);
            };
        }
    };
    const fsModule = {
        exec(command, params, env) {
            execs.push({ command, params, env });
            return Promise.resolve({ code: 0, stdout: '', stderr: '' });
        }
    };

    function load(name, file) {
        const source = fs.readFileSync(file, 'utf8');
        const requires = Array.from(source.matchAll(/^'require ([^']+)';$/gm), match => match[1]);
        const factory = vm.runInContext(
            `(function(window, document, L, E, _, ${requires.join(', ')}) {\n${source}\n})`,
            context, { filename: file });
        return factory(window, document, LuCI.prototype,
            LuCI.prototype.dom.create.bind(LuCI.prototype.dom), value => value,
            ...requires.map(dependency => {
                if (!modules[dependency])
                    throw new Error(`Missing module ${dependency} required by ${name}`);
                return modules[dependency];
            }));
    }

    modules.validation = load('validation', path.join(resourcesDir, 'validation.js'));
    modules.rpc = rpc;
    modules.fs = fsModule;
    const UCI = load('uci', path.join(resourcesDir, 'uci.js'));
    modules.uci = new UCI();
    const UI = load('ui', path.join(resourcesDir, 'ui.js'));
    modules.ui = new UI();
    const Form = load('form', path.join(resourcesDir, 'form.js'));
    modules.form = new Form();
    const View = load('ddns', path.join(appDir,
        'htdocs/luci-static/resources/view/svtool/ddns.js'));

    return { ...modules, view: new View(), disk, writes, execs, document };
}

function domainsOnDisk(disk) {
    return Object.values(disk.aliddns).filter(item => item['.type'] === 'domain');
}

function domainIDsOnDisk(disk) {
    return domainsOnDisk(disk).map(item => item['.name']).sort();
}

async function openDomainModal(runtime, grid, sid) {
    await grid.renderMoreOptionsModal(sid);
    const modalMap = runtime.dom.findClassInstance(grid.getActiveModalMap());
    assert(modalMap instanceof runtime.form.Map, 'domain editor must be a real modal Map');
    const fields = modalMap.children[0];
    assert(fields instanceof runtime.form.NamedSection);
    return { modalMap, fields };
}

function setDomainFields(fields, sid, values) {
    for (const [ option, value ] of Object.entries(values)) {
        const widget = fields.getUIElement(sid, option);
        widget.setValue(value);
        assert.equal(widget.getValue(), value);
        assert.equal(widget.isValid(), true, `${option}=${value} must pass existing validation`);
    }
}

async function saveDomainModal(runtime, grid, sid, values) {
    const { modalMap, fields } = await openDomainModal(runtime, grid, sid);
    setDomainFields(fields, sid, values);
    await grid.handleModalSave(modalMap);
}

async function main() {
    const runtime = createRuntime();
    const { uci, dom, form, ui, view, disk, writes, execs, document } = runtime;

    await view.load();
    assert.equal(execs.length, 1, 'view.load must retain exactly one init start call');
    assert.deepEqual(execs[0].command, '/etc/init.d/aliddns');
    assert.deepEqual(Array.from(execs[0].params), [ 'start' ]);

    const root = await view.render([ null, null, '' ]);
    document.getElementById('maincontent').appendChild(root);
    const map = dom.findClassInstance(root);
    assert(map instanceof form.Map, 'view must render a real LuCI Map');
    assert.equal(map.config, 'aliddns');
    assert.equal(map.children.length, 2);

    const globalSection = map.children[0];
    const grid = map.children[1];
    assert(globalSection instanceof form.TypedSection);
    assert.equal(globalSection.sectiontype, 'global');
    assert.deepEqual(Array.from(globalSection.children, option => option.option), [
        'AccessKeyId', 'AccessKeySecret', 'TTL', 'DnsServer', 'UrlName', 'CronStart'
    ]);
    assert(grid instanceof form.GridSection, 'domain section must be a real GridSection');
    assert.equal(grid.sectiontype, 'domain');
    assert.equal(grid.anonymous, true);
    assert.equal(grid.addremove, true);
    assert.equal(grid.sortable, false);
    assert.equal(grid.nodescriptions, true);
    assert.deepEqual(Array.from(grid.children, option => option.option), [
        'Subdomain', 'Domain', 'Iptype'
    ]);

    assert.deepEqual(Array.from(uci.sections('aliddns', 'domain'), item => item['.name']),
        [ 'domain1', 'domain2' ], 'legacy named sections must retain their order and names');
    assert.equal(disk.aliddns.domain1['.anonymous'], false);
    assert.equal(disk.aliddns.domain2['.anonymous'], false);
    assert.equal(disk.aliddns.domain1.enabled, undefined);
    assert.equal(disk.aliddns.domain2.enabled, undefined);
    assert.equal(writes.length, 0, 'first load/render must not add, set, delete or order UCI sections');
    assert.equal(root.querySelectorAll('tr.cbi-section-table-row[data-sid]').length, 2);

    const settingsBefore = copy(disk.aliddns.settings);
    const domain2Before = copy(disk.aliddns.domain2);

    /* Edit only domain1 through the shipped modal and real Map.save path. */
    await saveDomainModal(runtime, grid, 'domain1', {
        Subdomain: '207',
        Domain: 'efdata.fun',
        Iptype: 'A'
    });
    await view.handleSave(null);
    assert.equal(disk.aliddns.domain1.Subdomain, '207');
    assert.equal(disk.aliddns.domain1.Domain, 'efdata.fun');
    assert.equal(disk.aliddns.domain1.Iptype, 'A');
    assert.equal(disk.aliddns.domain1.LegacyOption, 'preserve-me',
        'editing known options must preserve unknown legacy options');
    assert.deepEqual(disk.aliddns.domain2, domain2Before);
    assert.deepEqual(disk.aliddns.settings, settingsBefore);

    /* Cancel a newly opened row: it must not survive in local UCI or reach RPC. */
    const addWritesBeforeCancel = writes.length;
    await grid.handleAdd(null, null);
    const canceledSID = map.addedSection;
    assert(canceledSID, 'GridSection.handleAdd must track the temporary new row');
    const canceledModal = dom.findClassInstance(grid.getActiveModalMap());
    const canceledFields = canceledModal.children[0];
    setDomainFields(canceledFields, canceledSID, {
        Subdomain: '2804', Domain: 'example.com', Iptype: 'AAAA'
    });
    await grid.handleModalCancel(canceledModal);
    assert.equal(uci.get('aliddns', canceledSID), null, 'cancel must remove the temporary section');
    assert.equal(writes.length, addWritesBeforeCancel, 'canceling an unsaved row must not call UCI save');
    assert.equal(root.querySelectorAll('tr[data-sid]').length, 2);

    /* Add an anonymous section and persist it through the modal Map.save API. */
    await grid.handleAdd(null, null);
    const addedSID = map.addedSection;
    const { modalMap: addedModal, fields: addedFields } = await openDomainModal(runtime, grid, addedSID);
    assert.equal(addedModal.section, addedSID);
    setDomainFields(addedFields, addedSID, {
        Subdomain: '2804', Domain: 'example.com', Iptype: 'AAAA'
    });
    await grid.handleModalSave(addedModal);
    await view.handleSave(null);

    const addedDisk = domainsOnDisk(disk).find(item =>
        item.Subdomain === '2804' && item.Domain === 'example.com' && item.Iptype === 'AAAA');
    assert(addedDisk, 'new anonymous row must be persisted');
    assert.equal(addedDisk['.anonymous'], true);
    assert.notEqual(addedDisk['.name'], addedSID, 'temporary SID should be replaced by the UCI add result');
    assert.equal(disk.aliddns.domain1.Subdomain, '207');
    assert.deepEqual(disk.aliddns.domain2, domain2Before);
    assert.deepEqual(disk.aliddns.settings, settingsBefore);

    /* Delete only domain2; this uses GridSection -> UCI.remove -> Map.save. */
    await grid.handleRemove('domain2', null);
    await view.handleSave(null);
    assert.equal(disk.aliddns.domain2, undefined);
    assert(disk.aliddns.domain1, 'deleting domain2 must not delete domain1');
    assert(disk.aliddns[addedDisk['.name']], 'deleting domain2 must not delete the new row');
    assert.deepEqual(disk.aliddns.settings, settingsBefore);

    /* Historical host-record prefixes are not uciname/hostname values. */
    for (const subdomain of [ '404_6', '@' ]) {
        await saveDomainModal(runtime, grid, 'domain1', {
            Subdomain: subdomain,
            Domain: 'svsoft.fun'
        });
        await view.handleSave(null);
        assert.equal(disk.aliddns.domain1.Subdomain, subdomain,
            `${subdomain} must remain accepted for legacy configurations`);
    }

    /* Global settings still bind to the named settings section, independent of rows. */
    const domainsBeforeGlobalSave = copy(domainsOnDisk(disk));
    globalSection.getUIElement('settings', 'CronStart').setValue('7');
    globalSection.getUIElement('settings', 'TTL').setValue('300');
    await view.handleSave(null);
    assert.equal(disk.aliddns.settings.CronStart, '7');
    assert.equal(disk.aliddns.settings.TTL, '300');
    assert.deepEqual(domainsOnDisk(disk), domainsBeforeGlobalSave,
        'global saves must not rewrite domain values or section metadata');

    const snapshot = copy(disk);
    await view.handleSave(null);
    await view.handleSave(null);
    assert.deepEqual(disk, snapshot, 'repeated Save/reload must be idempotent');
    assert.deepEqual(domainIDsOnDisk(disk).sort(), [ 'domain1', addedDisk['.name'] ].sort());
    assert.equal(execs.length, 1, 'saving in the view must not add extra init start calls');

    console.log('PASS real LuCI GridSection: no-open-write, one init start, named legacy edit/delete, ' +
        'anonymous add/cancel, global settings, 404_6/@ compatibility and idempotent Save');
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
