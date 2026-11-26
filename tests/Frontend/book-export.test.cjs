const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

for (const status of ['none', 'generating', 'error', 'complete']) {
    test(`manuscript exports without codex when its status is ${status}`, async () => {
        let exported;
        const scope = {
            t: key => key,
            console,
            window: {
                api: {
                    getBookForExport: async () => ({success: true, data: {
                        title: '書名 <One>', author: 'A & B', codex_status: status,
                        codex_content: 'PRIVATE CODEX NOTES',
                        chapters: [{title: 'Chapter <1>', target_content: '<p>Text [[#1]] {{#2}}</p>'}],
                    }}),
                    exportBookToDocx: async data => { exported = data; return {success: true}; },
                },
                showAlert: () => assert.fail('Export should succeed'),
            },
        };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../public/src/js/exporter.js'), 'utf8')
            .replace(/import .*?;\s*/, '').replace('export async function', 'async function'), scope);
        await scope.exportBook(1);
        assert.equal(exported.author, 'A & B');
        assert.match(exported.exportedAt, /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/);
        assert.match(exported.htmlContent, /書名 &lt;One&gt;/);
        assert.match(exported.htmlContent, /A &amp; B/);
        assert.match(exported.htmlContent, /<p>Text  <\/p>/);
        assert.doesNotMatch(exported.htmlContent, /PRIVATE CODEX|\[\[#|\{\{#/);
    });
}
