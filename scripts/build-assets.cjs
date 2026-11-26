const esbuild = require('esbuild');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const entries = [
    'js/api.js',
    ...['theme', 'dashboard', 'modals', 'codex-editor', 'chat-window',
        'translation-memory', 'import-document', 'api-logs', 'splash', 'public']
        .map(name => `src/js/${name}.js`),
    'src/js/book-editor/chapter-main.js',
    'src/js/book-editor/editor-iframe-main.js',
    'dist/styles.css',
    'src/css/public.css',
];
const aliases = {
    'src/js/book-editor/chapter-main.js': 'dist/chapter-editor-bundle.js',
    'src/js/book-editor/editor-iframe-main.js': 'dist/editor-iframe-bundle.js',
};

function buildOptions() {
    return {
        absWorkingDir: root,
        entryPoints: entries.map(entry => `public/${entry}`),
        outbase: 'public',
        outdir: 'public/dist/assets',
        entryNames: '[dir]/[name]-[hash]',
        assetNames: '[name]-[hash]',
        bundle: true,
        platform: 'browser',
        format: 'iife',
        loader: {'.ttf': 'file', '.woff': 'file', '.woff2': 'file'},
        metafile: true,
        logLevel: 'info',
        plugins: [{
            name: 'asset-manifest',
            setup(build) {
                build.onEnd(result => {
                    if (result.errors.length) return;
                    const manifest = {};
                    for (const [output, info] of Object.entries(result.metafile.outputs)) {
                        if (!info.entryPoint) continue;
                        const entry = info.entryPoint.replaceAll('\\', '/').replace(/^public\//, '');
                        manifest['/' + (aliases[entry] || entry)] = '/' + output.replaceAll('\\', '/').replace(/^public\//, '');
                    }
                    const filename = path.join(root, 'public/dist/manifest.json');
                    fs.writeFileSync(filename + '.tmp', JSON.stringify(manifest, null, 2) + '\n');
                    fs.renameSync(filename + '.tmp', filename);
                });
            },
        }],
    };
}

async function main() {
    const options = buildOptions();
    // Retain earlier hashed files so pages already open can finish loading them.
    if (process.argv.includes('--watch')) {
        const context = await esbuild.context(options);
        await context.watch();
    } else {
        await esbuild.build(options);
    }
}

module.exports = {buildOptions};

if (require.main === module) {
    main().catch(error => {
        console.error(error);
        process.exitCode = 1;
    });
}
