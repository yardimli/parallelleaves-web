const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const {buildOptions} = require('../../scripts/build-assets.cjs');

test('changing only the exporter changes the dashboard filename', async () => {
    const options = {
        ...buildOptions(),
        entryPoints: ['public/src/js/dashboard.js'],
        write: false,
        logLevel: 'silent',
        plugins: [],
    };
    const first = await esbuild.build(options);
    const unchanged = await esbuild.build(options);
    const changed = await esbuild.build({...options, plugins: [{
        name: 'simulate-exporter-change',
        setup(build) {
            build.onLoad({filter: /[\\/]exporter\.js$/}, args => ({
                contents: fs.readFileSync(args.path, 'utf8') + '\nwindow.exportVersionProbe = true;',
                resolveDir: path.dirname(args.path),
                loader: 'js',
            }));
        },
    }]});
    assert.equal(first.outputFiles[0].path, unchanged.outputFiles[0].path);
    assert.notEqual(first.outputFiles[0].path, changed.outputFiles[0].path);
    assert.match(first.outputFiles[0].path, /dashboard-[A-Z0-9]+\.js$/);
    assert.match(first.outputFiles[0].text, /exportBookToDocx/);
});
