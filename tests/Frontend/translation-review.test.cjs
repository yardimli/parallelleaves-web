const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {buildSync}=require('esbuild');
const {chromium}=require('playwright');
const root=path.join(__dirname,'../..');
test('review selects intersecting blocks, edits prompt, blocks the screen, persists markers and reports partial errors',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try {
  const page=await browser.newPage();let requests=[],fail=false;
  await page.route('https://review.test/**',async route=>{
   const url=route.request().url();
   if(url.endsWith('/models')) return route.fulfill({json:{models:[{id:'openai/gpt-6-astra',name:'OpenAI Astra'},{id:'openai/gpt-6-sol',name:'OpenAI Sol'}]}});
   if(url.endsWith('/translation-review') || url.endsWith('/translation-review/batch')) {
    const body=route.request().postDataJSON(); requests.push(body);
    await new Promise(r=>setTimeout(r,100));
    return fail ? route.fulfill({status:502,json:{message:'Provider unavailable'}}) : route.fulfill({json:{reviews:[{review_key:'ai-test'}],target_content:body.target_html.replace(`[[#${body.block}]]`,`[[#${body.block}]][[!ai-test]]`)}});
   }
   if(url.endsWith('/editorial-reviews'))return route.fulfill({json:{reviews:[]}});
   return route.fulfill({contentType:'text/html',body:'<html><body></body></html>'});
  });
  await page.goto('https://review.test/');
  await page.setContent('<button id="js-toolbar-review-btn">Review translation</button><div id="js-source-column-container"><div data-chapter-id="11"><div class="source-content-readonly">[[#1]]One{{#1}}[[#2]]Two{{#2}}[[#3]]Three{{#3}}</div></div></div><div id="target"></div><aside id="editorial-reviews-column"><p id="editorial-review-status"></p><div id="editorial-review-list"></div></aside>');
  const bundle=buildSync({stdin:{contents:`export {initI18n} from './public/src/js/i18n.js';export {createChapterEditor} from './public/src/js/book-editor/chapter-editor.js';export * from './public/src/js/book-editor/translation-review.js';`,resolveDir:root},bundle:true,write:false,format:'iife',globalName:'Review',platform:'browser'}).outputFiles[0].text;
  await page.addScriptTag({content:bundle});
  await page.evaluate(async labels=>{
   window.initialLanguageFiles={en:{editor:labels}};await Review.initI18n();
   window.alerts=[];window.showAlert=s=>alerts.push(s);window.api={updateChapterField:async()=>({success:true})};
   window.ed=Review.createChapterEditor(document.getElementById('target'),()=>{});
   ed.dispatch({type:'init',payload:{initialHtml:'<p>[[#1]]Birinci <em>blok</em>.{{#1}}</p><p>[[#2]]İkinci blok.{{#2}}</p><p>[[#3]]Üçüncü blok.{{#3}}</p>',chapterId:11,field:'target_content',isEditable:true}});
   window.views=new Map([['11',{editor:ed,mount:document.getElementById('target')}]]);
   Review.setupTranslationReview(10,views,{activeChapter:()=>11,beforeRun:async()=>{}});
   const bs=Review.documentBlocks(ed.view.state.doc);window.bs=bs;
   // Half-open selections must not include the next block at an exact boundary.
   window.intersection=Review.intersectingBlocks(bs,bs[0].from+9,bs[1].from).map(b=>b.number);
   ed.view.dispatch(ed.view.state.tr.setSelection(ed.view.state.selection.constructor.create(ed.view.state.doc,bs[0].from+9,bs[1].from+10)));
  },JSON.parse(fs.readFileSync(path.join(root,'lang/en/editor.json'),'utf8')));
  assert.deepEqual(await page.evaluate(()=>intersection),[1]);
  await page.locator('#js-toolbar-review-btn').click();
  await page.locator('#ai-review-model option').first().waitFor({state:'attached'});
  assert.equal(await page.locator('#ai-review-scope').inputValue(),'selected');
  assert.match(await page.locator('#ai-review-scope option').first().textContent(),/\(2\)/);
  await page.locator('#ai-review-model').selectOption('openai/gpt-6-sol');
  const slider=page.locator('#ai-review-approach');
  assert.equal(await page.locator('#ai-review-model').inputValue(),'openai/gpt-6-sol');
  assert.equal(await slider.inputValue(),'1');
  assert.equal(await page.locator('#ai-review-approach-value').textContent(),'Slightly free');
  const defaults=[];
  for(let position=-3;position<=3;position++) {
   await slider.fill(String(position));
   defaults.push(await page.locator('#ai-review-prompt').inputValue());
  }
  assert.equal(new Set(defaults).size,7);
  assert.match(defaults[0],/Very literal focus/);
  assert.match(defaults[6],/Very free focus/);
  await slider.fill('-2');
  await page.locator('#ai-review-prompt').fill('My closer-reading instructions.');
  await slider.fill('1');
  assert.equal(await page.locator('#ai-review-prompt').inputValue(),defaults[4]);
  await page.locator('#ai-review-prompt').fill('My freer-reading instructions.');
  await slider.fill('-2');
  assert.equal(await page.locator('#ai-review-prompt').inputValue(),'My closer-reading instructions.');
  await slider.fill('1');
  assert.equal(await page.locator('#ai-review-prompt').inputValue(),'My freer-reading instructions.');
  await page.getByRole('button',{name:'Cancel',exact:true}).click();
  // Preferences are shared with another book and restored when opening a fresh dialog.
  await page.evaluate(()=>Review.setupTranslationReview(20,views,{activeChapter:()=>11,beforeRun:async()=>{}}));
  await page.locator('#js-toolbar-review-btn').click();
  await page.locator('#ai-review-model option').first().waitFor({state:'attached'});
  assert.equal(await page.locator('#ai-review-model').inputValue(),'openai/gpt-6-sol');
  assert.equal(await slider.inputValue(),'1');
  assert.equal(await page.locator('#ai-review-prompt').inputValue(),'My freer-reading instructions.');
  await page.getByRole('button',{name:'Restore default for this position'}).click();
  assert.equal(await page.locator('#ai-review-prompt').inputValue(),defaults[4]);
  await page.locator('#ai-review-prompt').fill('Only check spelling.');
  await page.getByRole('button',{name:'Run review',exact:true}).click();
  await page.getByRole('status').filter({hasText:'This may take some time'}).waitFor();
  assert.equal(await page.locator('dialog[open]').count(),1);
  await page.waitForFunction(()=>alerts.length===1);
  assert.deepEqual(requests.map(r=>r.block),[1,2]);
  assert.equal(requests[0].prompt,'Only check spelling.');
  assert.equal(requests[0].model,'openai/gpt-6-sol');
  assert.match(await page.evaluate(()=>ed.view.state.doc.textContent),/\[\[!ai-test\]\]/);
  assert.equal(await page.locator('dialog[open]').count(),0);
  // Whole manuscript is explicit; a provider failure still removes the blocking spinner.
  fail=true;
  await page.locator('#js-toolbar-review-btn').click();
  await page.locator('#ai-review-model option').first().waitFor({state:'attached'});
  await page.locator('#ai-review-scope').selectOption('all');
  await page.getByRole('button',{name:'Run review',exact:true}).click();
  await page.waitForFunction(()=>alerts.length===2);
  assert.match(await page.evaluate(()=>alerts[1]),/Provider unavailable/);
  assert.equal(await page.locator('dialog[open]').count(),0);
  // Browser persistence survives navigation without any preference database/API request.
  await page.reload();
  const stored=await page.evaluate(()=>JSON.parse(localStorage.getItem('parallel-leaves.translation-review.preferences.v1')));
  assert.equal(stored.model,'openai/gpt-6-sol');
  assert.equal(stored.position,1);
  assert.equal(stored.prompts['1'],'Only check spelling.');
  assert.equal(stored.prompts['-2'],'My closer-reading instructions.');
 }finally{await browser.close();}
});
