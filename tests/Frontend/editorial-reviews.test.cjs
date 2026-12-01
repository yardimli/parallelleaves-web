const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {buildSync} = require('esbuild');
const {chromium} = require('playwright');
const root = path.join(__dirname,'../..');

test('review anchors persist through editing, sync both texts, confirm deletion, preserve edits and prevent marker resurrection', async () => {
    const browser=await chromium.launch({channel:'chrome',headless:true});
    try {
        const page=await browser.newPage({viewport:{width:1500,height:900}});
        const reviews=[{review_key:'m-1',chapter_id:11,note:'Check historical currency',source_quote:'Daler',target_quote:'Akçe',status:'open',resolution_note:null}];
        let failDelete = false, deletes = 0;
        await page.route('http://editor.test/**',async route=>{
            const request=route.request();
            if(request.url().includes('/editorial-reviews')) {
                if(request.method()==='DELETE') {
                    deletes++;
                    assert.equal(request.postDataJSON().confirmed,true);
                    if(failDelete) { await route.fulfill({status:500,contentType:'application/json',body:JSON.stringify({message:'Delete failed'})}); return; }
                    reviews.splice(0,reviews.length);
                }
                await route.fulfill({contentType:'application/json',body:JSON.stringify(request.method()==='DELETE'?{deleted:true,review_key:'m-1'}:{reviews})});
            } else await route.fulfill({contentType:'text/html',body:'<html><body></body></html>'});
        });
        await page.goto('http://editor.test/');
        const blade=fs.readFileSync(path.join(root,'resources/views/pages/chapter-editor.blade.php'),'utf8');
        const layout=blade.slice(blade.indexOf('<div class="flex-grow flex min-h-0 relative editorial-workspace"'),blade.indexOf('</aside>')+8);
        const translated=layout.replace(/\{\{ \$tr\('[^']*', '([^']*)'\) \}\}/g,'$1');
        await page.setContent('<style>'+fs.readFileSync(path.join(root,'public/dist/styles.css'),'utf8')+blade.match(/<style>([\s\S]*?)<\/style>/)[1]+'body{margin:0}.editorial-workspace{display:flex;height:800px}.overflow-y-auto{overflow-y:auto}aside{box-sizing:border-box}</style>'+translated+'</div>');
        const bundle=buildSync({stdin:{contents:`export {initI18n} from './public/src/js/i18n.js'; export {createChapterEditor} from './public/src/js/book-editor/chapter-editor.js'; export {setupEditorialReviews} from './public/src/js/book-editor/editorial-reviews.js'; export {processSourceContentForMarkers,htmlToPlainText} from './public/src/utils/html-processing.js';`,resolveDir:root},bundle:true,write:false,format:'iife',globalName:'ReviewTest',platform:'browser'}).outputFiles[0].text;
        await page.addScriptTag({content:bundle});
        await page.evaluate(async en=>{
            window.initialLanguageFiles={en:{editor:en}}; await ReviewTest.initI18n();
            const source=document.getElementById('js-source-column-container');
            const target=document.getElementById('js-target-column-container');
            source.innerHTML=ReviewTest.processSourceContentForMarkers('<p>[[!m-1]]Daler</p>');
            window.saved=[];
            window.editor=ReviewTest.createChapterEditor(target,(type,payload)=>window.saved.push({type,payload}));
            editor.dispatch({type:'init',payload:{initialHtml:'<p>[[!m-1]]Akçe</p>',chapterId:11,field:'target_content',isEditable:true}});
            window.views=new Map([['11',{mount:target,editor}]]);
            ReviewTest.setupEditorialReviews(10,views);
        },JSON.parse(fs.readFileSync(path.join(root,'lang/en/editor.json'),'utf8')));
        await page.locator('[data-review-key="m-1"]').waitFor();
        assert.equal(await page.locator('.editorial-review-card details, .editorial-review-card summary').count(),0);
        assert.equal(await page.locator('.editorial-review-card blockquote').nth(0).innerText(),'Daler');
        assert.equal(await page.locator('.editorial-review-card blockquote').nth(1).innerText(),'Akçe');
        assert.ok(await page.locator('.editorial-review-card blockquote').nth(0).isVisible());
        assert.ok(await page.locator('.editorial-review-card blockquote').nth(1).isVisible());
        const widths=await page.evaluate(()=>['js-source-column-container','js-target-column-container','editorial-reviews-column'].map(id=>document.getElementById(id).getBoundingClientRect().width));
        assert.deepEqual(widths,[600,600,300]);
        await page.locator('#js-target-column-container [data-review-id="m-1"]').click();
        assert.equal(await page.locator('.editorial-review-card.is-active').count(),1);
        assert.equal(await page.locator('.editorial-location').count(),2);
        const saved=await page.evaluate(()=>{
            editor.view.dispatch(editor.view.state.tr.insertText(' edited',editor.view.state.doc.content.size-1));
            editor.dispatch({type:'prepareForGetFullHtml'});
            return window.saved.findLast(e=>e.type==='fullHtmlResponse').payload.html;
        });
        assert.match(saved,/\[\[!m-1\]\]/);
        assert.doesNotMatch(await page.evaluate(html=>ReviewTest.htmlToPlainText(html),saved),/\[\[!/);
        // Cancelling leaves the review, both markers and the server untouched.
        page.once('dialog',dialog=>dialog.dismiss());
        await page.locator('.editorial-review-card button').last().click();
        assert.equal(deletes,0);
        assert.equal(await page.locator('[data-review-id="m-1"]').count(),2);
        // Failure also leaves content intact and permits retry.
        failDelete=true;
        page.once('dialog',dialog=>dialog.accept());
        await page.locator('.editorial-review-card button').last().click();
        await page.waitForFunction(()=>document.getElementById('editorial-review-status').textContent==='Delete failed');
        assert.equal(await page.locator('[data-review-id="m-1"]').count(),2);
        failDelete=false;
        page.once('dialog',async dialog=>{ assert.match(dialog.message(),/permanently delete/i); await dialog.accept(); });
        await page.locator('.editorial-review-card button').last().click();
        await page.waitForFunction(()=>document.querySelectorAll('.editorial-review-card').length===0);
        assert.equal(reviews.length,0);
        assert.equal(await page.locator('[data-review-id="m-1"]').count(),0);
        assert.match(await page.locator('#js-target-column-container').innerText(),/Akçe edited/);
        assert.equal(await page.locator('.editorial-location').count(),0);
        // Pasting an old marker (also how undo may resurrect one) strips it again.
        await page.evaluate(()=>editor.view.dispatch(editor.view.state.tr.insertText('[[!m-1]]')));
        assert.doesNotMatch(await page.evaluate(()=>editor.view.state.doc.textContent),/\[\[!/);
        const after=await page.evaluate(()=>window.saved.filter(e=>e.type==='contentChanged').at(-1).payload.value);
        assert.doesNotMatch(after,/\[\[!/);
        assert.equal(await page.locator('#editorial-review-filter').count(),0);
        assert.equal(await page.locator('.editorial-review-card').count(),0);
        await page.evaluate(()=>ReviewTest.setupEditorialReviews(10,views));
        await page.waitForFunction(()=>document.getElementById('editorial-review-status').textContent==='0 / 0');
        assert.equal(await page.locator('.editorial-review-card').count(),0);
        if(process.env.REVIEW_SCREENSHOT) await page.screenshot({path:process.env.REVIEW_SCREENSHOT});
    } finally { await browser.close(); }
});
