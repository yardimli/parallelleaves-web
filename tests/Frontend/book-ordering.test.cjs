const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {buildSync}=require('esbuild');
const {chromium}=require('playwright');
test('cover drag saves order, click opens, cancel and failed saves restore, keyboard reorders',async()=>{
    const browser=await chromium.launch({channel:'chrome',headless:true});
    try {
        const page=await browser.newPage({viewport:{width:1000,height:900}});
        let fail=false, requests=[];
        await page.route('http://ordering.test/**',async route=>{
            if(route.request().url().endsWith('/reorder')){
                requests.push(route.request().postDataJSON().book_ids);
                await route.fulfill({status:fail?500:200,contentType:'application/json',body:JSON.stringify(fail?{message:'Save failed'}:{success:true})});
            } else await route.fulfill({contentType:'text/html',body:'<html><body></body></html>'});
        });
        await page.goto('http://ordering.test/');
        const root=path.join(__dirname,'../..');
        const bundle=buildSync({entryPoints:[path.join(root,'public/src/js/book-ordering.js')],bundle:true,write:false,format:'iife',globalName:'Ordering'}).outputFiles[0].text;
        await page.addScriptTag({content:bundle});
        await page.evaluate(()=>{
            document.body.innerHTML='<div id="book-list">'+[1,2,3].map(id=>`<div data-book-id="${id}" style="height:180px;display:flex;border:1px solid;margin:10px"><figure style="margin:0;width:120px;background:#aac">Cover ${id}<img alt="cover"></figure><h2>Book ${id}</h2></div>`).join('')+'</div>';
            window.opened=0;window.errors=[];window.order=[];
            const list=document.getElementById('book-list');
            window.ordering=Ordering.setupBookOrdering(list,{label:k=>k,onOrder:ids=>window.order=ids,onError:e=>errors.push(e)});
            list.querySelectorAll('[data-book-id]').forEach(card=>{ordering.prepare(card);card.querySelector('figure').addEventListener('click',()=>opened++);});
        });
        const order=()=>page.locator('#book-list > div').evaluateAll(nodes=>nodes.map(n=>Number(n.dataset.bookId)));
        await page.locator('[data-book-id="1"] figure').click();assert.equal(await page.evaluate(()=>opened),1);
        async function drag(id,target,cancel=false){
            const from=await page.locator(`[data-book-id="${id}"] figure`).boundingBox();
            const to=await page.locator(`[data-book-id="${target}"]`).boundingBox();
            await page.mouse.move(from.x+40,from.y+40);await page.mouse.down();
            await page.mouse.move(to.x+200,to.y+to.height-15,{steps:8});
            if(cancel)await page.keyboard.press('Escape');
            await page.mouse.up();
        }
        await drag(1,3);
        await page.waitForFunction(()=>!ordering.busy);
        assert.deepEqual(await order(),[2,3,1]);assert.deepEqual(requests[0],[2,3,1]);
        assert.equal(await page.evaluate(()=>opened),1);
        await drag(2,1,true);assert.deepEqual(await order(),[2,3,1]);assert.equal(requests.length,1);
        fail=true;await drag(2,1);await page.waitForFunction(()=>errors.length===1);
        assert.deepEqual(await order(),[2,3,1]);
        fail=false;
        await page.locator('[data-book-id="1"] figure').focus();await page.keyboard.press('Alt+ArrowUp');
        await page.waitForFunction(()=>!ordering.busy);
        assert.deepEqual(await order(),[2,1,3]);assert.deepEqual(requests.at(-1),[2,1,3]);
        assert.deepEqual(await page.evaluate(()=>order),['2','1','3']);
    } finally {await browser.close();}
});
