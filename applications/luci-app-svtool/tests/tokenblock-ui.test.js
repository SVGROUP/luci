'use strict';

/* Execute the shipped view with LuCI's real classes and a DOM; only RPC is fake. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const appDir = path.resolve(__dirname, '..');
const resourcesDir = path.resolve(appDir, '../../modules/luci-base/htdocs/luci-static/resources');
const weekdays = [ 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun' ];
const copy = value => JSON.parse(JSON.stringify(value));

function section(sid, days, start, end, extra = {}) {
    return {
        '.name': sid, '.type': 'rule', '.anonymous': true, '.index': 0,
        name: sid, enabled: '1', days, start_time: start, end_time: end,
        action: 'deny', ...extra
    };
}

function initialConfiguration() {
    return {
        svtool_tokenblock: {
            global: {
                '.name': 'global', '.type': 'svtool_tokenblock', '.anonymous': false,
                '.index': 0, enabled: '1', token_pattern: 'WM2012'
            },
            legacy_weekdays: section('legacy_weekdays', weekdays.slice(0, 5), '18:30', '20:30'),
            legacy_saturday: section('legacy_saturday', [ 'Sat' ], '12:00', '13:00', { action: 'allow' }),
            legacy_sunday: section('legacy_sunday', [ 'Sun' ], '12:00', '13:00', { action: 'allow' })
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
    const context = vm.createContext({
        window, document, console, Intl, Date, Math, JSON, Promise,
        setTimeout, clearTimeout, setInterval, clearInterval,
        DOMParser: window.DOMParser, CustomEvent: window.CustomEvent,
        Node: window.Node, XMLHttpRequest: function() {}, navigator: {}
    });
    vm.runInContext(fs.readFileSync(path.join(resourcesDir, 'luci.js'), 'utf8'), context,
        { filename: 'luci.js' });
    /* LuCI's template includes string.format before loading view classes. */
    vm.runInContext(`String.prototype.format = String.prototype.format || function(...args) {
        let index = 0;
        return this.replace(/%(?:0(\\d+))?([sdx])/g, (match, width, type) => {
            const value = args[index++];
            const text = type === 'x' ? Math.floor(value).toString(16) : String(value);
            return width ? text.padStart(Number(width), '0') : text;
        });
    };`, context);
    const LuCI = window.LuCI;
    context.L = LuCI.prototype;
    context.E = context.L.dom.create.bind(context.L.dom);
    context._ = value => value;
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
                else if (spec.object !== 'luci.svtool_tokenblock')
                    throw new Error(`Unexpected RPC ${spec.object}.${spec.method}`);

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
        declare() { return () => Promise.resolve(null); },
        stat: () => Promise.resolve(null), read: () => Promise.resolve('')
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
    const View = load('tokenblock', path.join(appDir,
        'htdocs/luci-static/resources/view/svtool/tokenblock.js'));
    return { ...modules, view: new View(), disk, document };
}

function rules(uci) {
    return uci.sections('svtool_tokenblock', 'rule');
}

function savedRules(disk) {
    return Object.values(disk.svtool_tokenblock).filter(rule => rule['.type'] === 'rule');
}

async function main() {
    const { uci, dom, form, view, disk, document } = createRuntime();
    await view.load();
    const root = await view.render([ null, null, '' ]);
    document.getElementById('maincontent').appendChild(root);
    const map = dom.findClassInstance(root);
    assert(map instanceof form.Map, 'view must render a real LuCI Map');

    let current = rules(uci);
    assert.equal(current.length, 7, 'legacy Mon-Fri group must split into five rules');
    assert.equal(savedRules(disk).length, 3, 'opening the page must not write UCI');
    for (const rule of current)
        assert.deepEqual(Array.from(rule.days), [ rule.days[0] ],
            `${rule['.name']} still has shared weekdays`);
    assert.deepEqual(Array.from(current, rule => rule.days[0]), weekdays,
        'split must preserve UCI group order');
    const grids = map.children.filter(child => child instanceof form.GridSection);
    assert.equal(grids.length, 7);
    grids.forEach((grid, index) => {
        const visible = current.filter(rule => grid.filter(rule['.name'])).map(rule => rule.days[0]);
        assert.deepEqual(Array.from(visible), [ weekdays[index] ], `${weekdays[index]} table has foreign rules`);
    });

    /* Save through the real view -> Map.parse() -> UCI -> Map.load() path. */
    await view.handleSave(null);
    assert.equal(savedRules(disk).length, 7, 'first Save must persist the migration');
    assert.equal(rules(uci).length, 7, 'save/reload must not clone again');
    const before = copy(disk);
    const monday = savedRules(disk).find(rule => rule.days[0] === 'Mon');
    await grids[0].renderMoreOptionsModal(monday['.name']);
    let modalMap = dom.findClassInstance(grids[0].getActiveModalMap());
    assert(modalMap instanceof form.Map);
    modalMap.children[0].getUIElement(monday['.name'], 'start_time').setValue('19:15');
    modalMap.children[0].getUIElement(monday['.name'], 'end_time').setValue('21:45');
    await grids[0].handleModalSave(modalMap);
    await view.handleSave(null);
    assert.equal(disk.svtool_tokenblock[monday['.name']].start_time, '19:15');
    assert.equal(disk.svtool_tokenblock[monday['.name']].end_time, '21:45');
    for (const sid of Object.keys(before.svtool_tokenblock)) {
        if (sid !== monday['.name'])
            assert.deepEqual(disk.svtool_tokenblock[sid], before.svtool_tokenblock[sid],
                `${sid} changed while editing Monday`);
    }

    /* Use the handlers installed by the view, then save complete new intervals. */
    for (const day of [ 'Mon', 'Tue' ]) {
        const grid = grids[weekdays.indexOf(day)];
        for (let i = 0; i < 2; i++) {
            await grid.handleAdd(null, null);
            const added = map.addedSection;
            assert.deepEqual(Array.from(uci.get('svtool_tokenblock', added, 'days')), [ day ]);
            modalMap = dom.findClassInstance(grid.getActiveModalMap());
            assert(modalMap instanceof form.Map);
            const fields = modalMap.children[0];
            for (const [ option, value ] of [
                [ 'name', `${day}-extra-${i}` ], [ 'start_time', '19:00' ],
                [ 'end_time', '20:00' ], [ 'action', 'deny' ]
            ])
                fields.getUIElement(added, option).setValue(value);
            await grid.handleModalSave(modalMap);
        }
    }
    await view.handleSave(null);
    assert.equal(savedRules(disk).length, 11);
    assert.equal(savedRules(disk).filter(rule => rule.days[0] === 'Mon').length, 3);
    assert.equal(savedRules(disk).filter(rule => rule.days[0] === 'Tue').length, 3);
    assert.equal(savedRules(disk).filter(rule => rule.days[0] === 'Wed').length, 1);
    const snapshot = copy(disk);
    await view.handleSave(null);
    assert.deepEqual(disk, snapshot, 'repeated real Save/reload must be idempotent');
    for (const rule of rules(uci))
        assert.equal(rule.days.length, 1);
    console.log('PASS real LuCI form: legacy migration, DOM edit/save, seven-day isolation, multi-interval add and reload');
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
