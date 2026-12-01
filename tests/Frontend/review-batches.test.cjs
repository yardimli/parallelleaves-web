const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {buildSync}=require('esbuild');
const {chromium}=require('playwright');
const root=path.join(__dirname,'../..');

test('whole-book AJAX groups 5000 words, stops safely, resumes after reload, and restarts without removing notes',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try {
  const page=await browser.newPage();let requests=[],release,hold=true;
  let target=[1,2,3].map(n=>`<p>[[#${n}]]Translation ${n}.{{#${n}}}</p>`).join('');
  const bundle=buildSync({stdin:{contents:`export {initI18n} from './public/src/js/i18n.js';export {createChapterEditor} from './public/src/js/book-editor/chapter-editor.js';export * from './public/src/js/book-editor/translation-review.js';export * from './public/src/js/book-editor/review-batches.js';`,resolveDir:root},bundle:true,write:false,format:'iife',globalName:'Review',platform:'browser'}).outputFiles[0].text;
  await page.route('https://batch.test/**',async route=>{
   const url=route.request().url();
   if(url.endsWith('/models')) return route.fulfill({json:{models:[{id:'openai/gpt-6-sol',name:'Sol'}]}});
   if(url.endsWith('/editorial-reviews')) return route.fulfill({json:{reviews:[]}});
   if(url.endsWith('/batch')) {
    const body=route.request().postDataJSON();requests.push(body);
    if(hold) await new Promise(resolve=>{release=resolve;});
    target=body.chapters[0].target_html;
    for(const b of body.blocks) if(!target.includes(`[[!r-000${b.block}]]`)) target=target.replace(`[[#${b.block}]]`,`[[#${b.block}]][[!r-000${b.block}]]`);
    return route.fulfill({json:{reviews:[],chapters:[{chapter_id:11,target_content:target}]}});
   }
   return route.fulfill({contentType:'text/html',body:'<html><body></body></html>'});
  });
  const init=async()=>{
   await page.goto('https://batch.test/');
   await page.setContent('<button id="js-toolbar-review-btn">Review</button><div id="js-source-column-container"><div data-chapter-id="11"><div class="source-content-readonly"></div></div></div><div id="target"></div><aside id="editorial-reviews-column"><p id="editorial-review-status"></p><div id="editorial-review-list"></div></aside>');
   await page.addScriptTag({content:bundle});
   await page.evaluate(async ({labels,target})=>{
    window.initialLanguageFiles={en:{editor:labels}};await Review.initI18n();
    document.querySelector('.source-content-readonly').innerHTML=[1,2,3].map(n=>`<p>[[#${n}]]${('source ').repeat(2400)}{{#${n}}}</p>`).join('');
    window.alerts=[];window.showAlert=s=>alerts.push(s);window.api={updateChapterField:async()=>({success:true})};
    window.ed=Review.createChapterEditor(document.getElementById('target'),()=>{});
    ed.dispatch({type:'init',payload:{initialHtml:target,chapterId:11,field:'target_content',isEditable:true}});
    window.views=new Map([['11',{editor:ed,mount:document.getElementById('target')}]]);
    Review.setupTranslationReview(10,views,{activeChapter:()=>11,beforeRun:async()=>{}});
   },{labels:JSON.parse(fs.readFileSync(path.join(root,'lang/en/editor.json'),'utf8')),target});
  };
  const open=async()=>{await page.locator('#js-toolbar-review-btn').click();await page.locator('#ai-review-model option').first().waitFor({state:'attached'});};
  await init();await open();await page.locator('#ai-review-scope').selectOption('all');
  await page.getByRole('button',{name:'Run review',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[role="status"]')?.textContent.includes('Batch 1 / 2'));
  await page.waitForTimeout(100);
  assert.equal(requests.length,1);assert.deepEqual(requests[0].blocks.map(b=>b.block),[1,2]);
  assert.match(await page.locator('dialog[open]').innerText(),/7,200 source words/);
  await page.getByRole('button',{name:'Stop after current batch',exact:true}).click();
  hold=false;release();
  await page.waitForFunction(()=>alerts.length===1);
  assert.match(await page.evaluate(()=>alerts[0]),/2 \/ 3 blocks/);
  assert.equal(requests.length,1);
  assert.equal(await page.evaluate(()=>Object.keys(Review.readCheckpoint(10).completed).length),2);
  await init();await open();
  assert.equal(await page.locator('#ai-review-scope').inputValue(),'resume');
  await page.getByRole('button',{name:'Run review',exact:true}).click();
  await page.waitForFunction(()=>alerts.length===1);
  assert.deepEqual(requests[1].blocks.map(b=>b.block),[3]);
  assert.match(await page.evaluate(()=>alerts[0]),/3 \/ 3 blocks/);
  await open();await page.locator('#ai-review-scope').selectOption('all');
  await page.getByRole('button',{name:'Run review',exact:true}).click();
  await page.waitForFunction(()=>alerts.length===2);
  assert.deepEqual(requests.slice(2).map(r=>r.blocks.map(b=>b.block)),[[1,2],[3]]);
  assert.match(requests[2].chapters[0].target_html,/\[\[!r-0001\]\]/);
  // Source changes invalidate only the affected completed block.
  await page.evaluate(()=>{const el=document.querySelector('.source-content-readonly');el.innerHTML=el.innerHTML.replace('[[#1]]','[[#1]]Changed ');});
  await open();await page.getByRole('button',{name:'Run review',exact:true}).click();
  await page.waitForFunction(()=>alerts.length===3);
  assert.deepEqual(requests.at(-1).blocks.map(b=>b.block),[1]);
 } finally {await browser.close();}
});
