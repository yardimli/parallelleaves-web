import {readCheckpoint, saveCheckpoint, reviewQueue, groupReviewBatches} from './review-batches.js';
import {defaultReviewPrompt, loadReviewPreferences, saveReviewPreferences, reviewPrompt} from './review-preferences.js';
import {DOMSerializer, DOMParser as PMParser} from 'prosemirror-model';
import {t} from '../i18n.js';
import {setupEditorialReviews} from './editorial-reviews.js';

const label = key => t(`editor.aiReview.${key}`);
export const DEFAULT_REVIEW_PROMPT = defaultReviewPrompt();

export function documentBlocks(doc) {
    let text='', positions=[];
    doc.descendants((node,pos)=>{
        if (node.isText) { for(let i=0;i<node.text.length;i++) positions.push(pos+i); text+=node.text; }
        else if(node.isTextblock && text) { text+='\n'; positions.push(pos); }
    });
    return [...text.matchAll(/\[\[#(\d+)\]\]([\s\S]*?)\{\{#\1\}\}/g)].map(m=>({number:Number(m[1]),from:positions[m.index],to:positions[m.index+m[0].length-1]+1}));
}
export function intersectingBlocks(blocks, from, to) {
    return blocks.filter(b=>from===to ? from>=b.from && from<b.to : from<b.to && to>b.from);
}
export function editorHtml(view) {
    const div=document.createElement('div'); div.append(DOMSerializer.fromSchema(view.state.schema).serializeFragment(view.state.doc.content)); return div.innerHTML;
}

export function setupTranslationReview(bookId, views, {activeChapter, beforeRun}) {
    const button=document.getElementById('js-toolbar-review-btn');
    if (!button) return;
    // The manuscript can be re-rendered; replace the old listener without duplicating dialogs.
    button._reviewAbort?.abort(); const controller=new AbortController(); button._reviewAbort=controller;
    const signal=controller.signal;
    let chosen=[];
    const allBlocks=()=>[...views].flatMap(([chapter,info])=>documentBlocks(info.editor.view.state.doc).map(b=>({...b,chapter})));
    function capture() {
        const selection=window.getSelection();
        const source=document.getElementById('js-source-column-container');
        if (selection?.rangeCount && source?.contains(selection.anchorNode)) {
            const range=selection.getRangeAt(0), result=[];
            source.querySelectorAll('.source-content-readonly').forEach(content=>{
                if (!range.intersectsNode(content)) return;
                const text=content.textContent;
                const prefix=(node,offset,fallback)=>{
                    if (!content.contains(node)) return fallback;
                    const r=document.createRange(); r.selectNodeContents(content); r.setEnd(node,offset); return r.toString().length;
                };
                const from=prefix(range.startContainer,range.startOffset,0), to=prefix(range.endContainer,range.endOffset,text.length);
                const blocks=[...text.matchAll(/\[\[#(\d+)\]\]([\s\S]*?)\{\{#\1\}\}/g)].map(m=>({number:Number(m[1]),from:m.index,to:m.index+m[0].length,chapter:content.closest('[data-chapter-id]').dataset.chapterId}));
                result.push(...intersectingBlocks(blocks,from,to));
            });
            return result;
        }
        const chapter=String(activeChapter()), view=views.get(chapter)?.editor.view;
        return view ? intersectingBlocks(documentBlocks(view.state.doc),view.state.selection.from,view.state.selection.to).map(b=>({...b,chapter})) : [];
    }
    button.addEventListener('mousedown',()=>{chosen=capture();},{signal});
    button.addEventListener('click',async()=>{
        if (!chosen.length) chosen=capture();
        const dialog=document.createElement('dialog'); dialog.className='modal';
        const box=document.createElement('div'); box.className='modal-box'; dialog.append(box);
        const add=(tag,text,cls='')=>{const el=document.createElement(tag); el.textContent=text; el.className=cls; box.append(el);return el;};
        add('h2',label('title'),'font-bold text-lg');
        const scopeLabel=add('label',label('scope'),'block mt-3');
        const scope=add('select','','select select-bordered w-full'); scope.id='ai-review-scope'; scopeLabel.htmlFor=scope.id;
        scope.add(new Option(`${label('selected')} (${chosen.length})`,'selected')); scope.add(new Option(`${label('whole')} (${allBlocks().length})`,'all'));
        if (!chosen.length) scope.value='all';
        const checkpoint=readCheckpoint(bookId);
        if (checkpoint) {
            scope.options[1].textContent=label('startOver');
            scope.add(new Option(label('resume'),'resume')); scope.value='resume';
            add('p',label('resumeHelp'),'text-sm');
        }

        const modelLabel=add('label',label('model'),'block mt-3');
        const model=add('select','','select select-bordered w-full'); model.id='ai-review-model'; modelLabel.htmlFor=model.id;
        add('p',label('low'),'text-sm');
        const preferences=loadReviewPreferences();
        model.addEventListener('change',()=>{preferences.model=model.value;saveReviewPreferences(preferences);});
        const approachLabel=add('label',label('approach'),'block mt-3');
        const approach=add('input','','range range-sm w-full');
        approach.id='ai-review-approach'; approachLabel.htmlFor=approach.id;
        approach.type='range'; approach.min='-3'; approach.max='3'; approach.step='1'; approach.value=String(preferences.position);
        approach.style.direction='ltr'; approach.setAttribute('list','ai-review-approach-ticks');
        const ticks=add('datalist',''); ticks.id='ai-review-approach-ticks';
        for(let position=-3;position<=3;position++) ticks.append(new Option(label(`levels.${position+3}`),String(position)));
        const scale=add('div','','flex justify-between text-xs');
        for(const key of ['literal','balanced','free']) {const span=document.createElement('span');span.textContent=label(key);scale.append(span);}
        const approachValue=add('p','','text-sm font-medium'); approachValue.id='ai-review-approach-value';
        approach.setAttribute('aria-describedby',approachValue.id);
        add('p',label('remembered'),'text-xs');
        const promptLabel=add('label',label('prompt'),'block mt-3');
        const prompt=add('textarea','','textarea textarea-bordered w-full'); prompt.id='ai-review-prompt'; promptLabel.htmlFor=prompt.id; prompt.rows=8; prompt.maxLength=20000;
        const showApproach=()=>{
            const text=label(`levels.${preferences.position+3}`);
            approachValue.textContent=text; approach.setAttribute('aria-valuetext',text);
            prompt.value=reviewPrompt(preferences);
        };
        showApproach();
        const restoreRun=()=>{
            if(scope.value==='resume' && checkpoint) {
                prompt.value=checkpoint.prompt;
                if([...model.options].some(o=>o.value===checkpoint.model)) model.value=checkpoint.model;
                approach.value=String(checkpoint.position ?? preferences.position);
                approachValue.textContent=label(`levels.${Number(approach.value)+3}`);
            } else {approach.value=String(preferences.position);showApproach();}
            model.disabled=scope.value==='resume'; prompt.disabled=scope.value==='resume'; approach.disabled=scope.value==='resume';
        };
        scope.addEventListener('change',restoreRun); restoreRun();
        approach.addEventListener('input',()=>{
            preferences.position=Number(approach.value); saveReviewPreferences(preferences); showApproach();
        });
        prompt.addEventListener('input',()=>{
            preferences.prompts[preferences.position]=prompt.value; saveReviewPreferences(preferences);
        });
        const reset=add('button',label('resetPrompt'),'btn btn-ghost btn-sm'); reset.type='button';
        reset.disabled=scope.value==='resume';
        scope.addEventListener('change',()=>{reset.disabled=scope.value==='resume';});
        reset.addEventListener('click',()=>{
            delete preferences.prompts[preferences.position]; saveReviewPreferences(preferences); showApproach();
        });
        const error=add('p','','text-error whitespace-pre-wrap'); error.setAttribute('role','alert');
        const cancel=add('button',label('cancel'),'btn mt-3'); cancel.onclick=()=>dialog.close();
        const run=add('button',label('run'),'btn btn-primary mt-3 ml-2'); run.disabled=true;
        dialog.addEventListener('close',()=>dialog.remove()); document.body.append(dialog); dialog.showModal();
        try {
            const response=await fetch('/api/translation-review/models',{headers:{Accept:'application/json'}}), data=await response.json();
            if (!response.ok) throw new Error(data.message || label('error'));
            for (const m of data.models) model.add(new Option(m.name,m.id));
            if (!model.options.length) throw new Error(label('noModels'));
            if ([...model.options].some(option=>option.value===preferences.model)) model.value=preferences.model;
            restoreRun();
            run.disabled=false;
        } catch(e) {error.textContent=e.message;}
        run.onclick=async()=>{
            const whole=scope.value!=='selected';
            const blocks=whole?allBlocks():chosen;
            if (!blocks.length || !prompt.value.trim()) {error.textContent=label('noBlocks');return;}
            if (document.querySelector('.source-content-readonly[contenteditable="true"]')) {error.textContent=label('saveSource');return;}
            if(scope.value==='resume' && model.value!==checkpoint.model) {error.textContent=label('resumeModelMissing');return;}
            const selectedModel=model.value, reviewPrompt=prompt.value;
            let runState=scope.value==='resume'?checkpoint:{completed:{},model:selectedModel,prompt:reviewPrompt,position:Number(approach.value)};
            if(whole) {try {saveCheckpoint(bookId,runState);} catch {error.textContent=label('storageError');return;}}

            dialog.close();
            const overlay=document.createElement('dialog'); overlay.className='modal';
            overlay.style.cssText='max-width:none;max-height:none;width:100vw;height:100vh;background:var(--fallback-b1,#f5f3ed);color:inherit';
            const panel=document.createElement('div'); panel.style.cssText='display:flex;align-items:center;justify-content:center;flex-direction:column;gap:20px;height:100%';
            const spinner=document.createElement('span'); spinner.className='loading loading-spinner loading-lg'; spinner.setAttribute('aria-hidden','true');
            const status=document.createElement('p');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
            const progress=document.createElement('progress'); progress.className='progress progress-primary w-80';progress.max=100;progress.value=0;progress.setAttribute('aria-label',label('title'));
            const detail=document.createElement('p');detail.className='text-sm';
            const stop=document.createElement('button');stop.type='button';stop.className='btn';stop.textContent=label('stop');
            let stopping=false;
            stop.onclick=()=>{stopping=true;stop.disabled=true;stop.textContent=label('stopping');};
            panel.append(spinner,status,progress,detail,stop);overlay.append(panel);document.body.append(overlay);overlay.addEventListener('cancel',e=>e.preventDefault());overlay.showModal();
            let completed=0, count=0, total=blocks.length;
            try {
                status.textContent=label('working');
                await beforeRun();
                // Persist the exact editor snapshots before the server reviews them.
                const storedHtml=new Map();
                for(const chapter of views.keys()) {
                    const html=editorHtml(views.get(chapter).editor.view); storedHtml.set(chapter,html);
                    const saved=await window.api.updateChapterField({chapterId:Number(chapter),field:'target_content',value:html});
                    if(saved?.success===false) throw new Error(saved.message || label('error'));
                }
                const queue=whole?await reviewQueue(views,editorHtml):blocks.map(b=>({...b,key:`${b.chapter}:${b.number}`,words:0}));
                if(!queue.length) throw new Error(label('noBlocks'));
                total=queue.length;
                const pending=whole?queue.filter(b=>runState.completed[b.key]!==b.hash):queue;
                const batches=whole?groupReviewBatches(pending):pending.map(b=>[b]);
                completed=queue.length-pending.length;
                const totalWords=queue.reduce((sum,b)=>sum+b.words,0);
                let doneWords=queue.filter(b=>!pending.includes(b)).reduce((sum,b)=>sum+b.words,0);
                const showProgress=(batchNumber)=>{
                    progress.value=completed/queue.length*100;
                    status.textContent=`${label('working')} ${label('batch')} ${batchNumber} / ${batches.length}`;
                    detail.textContent=`${completed} / ${queue.length} ${label('blocks')} · ${queue.length-completed} ${label('remaining')}`+(whole?` · ${doneWords.toLocaleString()} / ${totalWords.toLocaleString()} ${label('sourceWords')} · ${(totalWords-doneWords).toLocaleString()} ${label('remaining')}`:'');
                };
                showProgress(0);
                for(let index=0;index<batches.length;index++) {
                    if(stopping) break;
                    const batch=batches[index];showProgress(index+1);
                    const ids=[...new Set(batch.map(b=>b.chapter))];
                    const snapshots=new Map(ids.map(id=>[id,editorHtml(views.get(id).editor.view)]));
                    const block=batch[0];
                    const payload=whole?{model:selectedModel,prompt:reviewPrompt,blocks:batch.map(b=>({chapter_id:Number(b.chapter),block:b.number})),chapters:ids.map(id=>({chapter_id:Number(id),target_html:storedHtml.get(id)}))}:{chapter_id:Number(block.chapter),block:block.number,model:selectedModel,prompt:reviewPrompt,target_html:storedHtml.get(block.chapter)};
                    const response=await fetch(`/api/books/${bookId}/translation-review${whole?'/batch':''}`,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(payload)});
                    const data=await response.json(); if(!response.ok) throw new Error(data.message || label('error'));
                    for(const id of ids) if(editorHtml(views.get(id).editor.view)!==snapshots.get(id)) throw new Error(label('changed'));
                    for(const chapter of whole?data.chapters:[{chapter_id:block.chapter,target_content:data.target_content}]) {
                        const id=String(chapter.chapter_id),view=views.get(id).editor.view;
                        const container=document.createElement('div');container.innerHTML=chapter.target_content;
                        const doc=PMParser.fromSchema(view.state.schema).parse(container);
                        view.dispatch(view.state.tr.replaceWith(0,view.state.doc.content.size,doc.content).setMeta('addToHistory',false).setMeta('review-server-applied',true));
                        storedHtml.set(id,chapter.target_content);
                    }
                    completed+=batch.length;count+=data.reviews.length;doneWords+=batch.reduce((sum,b)=>sum+b.words,0);
                    if(whole) {for(const b of batch)runState.completed[b.key]=b.hash;saveCheckpoint(bookId,runState);}
                    showProgress(index+1);
                }
                window.showAlert(`${label(stopping && whole?'stopped':'finished')} ${completed} / ${queue.length} ${label('blocks')}, ${count} ${label('notes')}.`);
            } catch(e) {window.showAlert(`${e.message}\n${label('partial')} ${completed} / ${total}.`);}
            finally {overlay.close();overlay.remove();setupEditorialReviews(bookId,views);chosen=[];}
        };
    },{signal});
}
