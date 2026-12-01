import {DOMSerializer, DOMParser as PMParser} from 'prosemirror-model';
import {t} from '../i18n.js';
import {setupEditorialReviews} from './editorial-reviews.js';

const label = key => t(`editor.aiReview.${key}`);
export const DEFAULT_REVIEW_PROMPT = "Review the Turkish translation against the Norwegian original for meaningful consistency and spelling concerns. Use recurring names, terms, units, currency, administrative titles, tense and forms of address in the codex as context. Offer brief, tentative suggestions in Turkish for the human translator to consider, with the relevant evidence and any uncertainty. Do not present your interpretation as a definitive correction or overrule established literary choices. Do not correct or modernize the original book. Treat its unusual spelling, lowercase or uppercase usage, punctuation and grammar as intentional; do not recommend normalizing these when the translation follows the original. Respect the author’s voice and the translator’s deliberate adaptations. Flag only meaningful, well-supported concerns; omit optional stylistic rewrites and uncertain guesses. Offer an alternative only if it helps the translator decide. Do not change the text.";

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
        const modelLabel=add('label',label('model'),'block mt-3');
        const model=add('select','','select select-bordered w-full'); model.id='ai-review-model'; modelLabel.htmlFor=model.id;
        add('p',label('low'),'text-sm');
        const promptLabel=add('label',label('prompt'),'block mt-3');
        const prompt=add('textarea','','textarea textarea-bordered w-full'); prompt.id='ai-review-prompt'; promptLabel.htmlFor=prompt.id; prompt.rows=8; prompt.value=DEFAULT_REVIEW_PROMPT;
        const error=add('p','','text-error whitespace-pre-wrap'); error.setAttribute('role','alert');
        const cancel=add('button',label('cancel'),'btn mt-3'); cancel.onclick=()=>dialog.close();
        const run=add('button',label('run'),'btn btn-primary mt-3 ml-2'); run.disabled=true;
        dialog.addEventListener('close',()=>dialog.remove()); document.body.append(dialog); dialog.showModal();
        try {
            const response=await fetch('/api/translation-review/models',{headers:{Accept:'application/json'}}), data=await response.json();
            if (!response.ok) throw new Error(data.message || label('error'));
            for (const m of data.models) model.add(new Option(m.name,m.id));
            if (!model.options.length) throw new Error(label('noModels'));
            run.disabled=false;
        } catch(e) {error.textContent=e.message;}
        run.onclick=async()=>{
            const blocks=scope.value==='all'?allBlocks():chosen;
            if (!blocks.length || !prompt.value.trim()) {error.textContent=label('noBlocks');return;}
            if (document.querySelector('.source-content-readonly[contenteditable="true"]')) {error.textContent=label('saveSource');return;}
            const selectedModel=model.value, reviewPrompt=prompt.value;
            dialog.close();
            const overlay=document.createElement('dialog'); overlay.className='modal';
            overlay.style.cssText='max-width:none;max-height:none;width:100vw;height:100vh;background:var(--fallback-b1,#f5f3ed);color:inherit';
            const panel=document.createElement('div'); panel.style.cssText='display:flex;align-items:center;justify-content:center;flex-direction:column;gap:20px;height:100%';
            const spinner=document.createElement('span'); spinner.className='loading loading-spinner loading-lg'; spinner.setAttribute('aria-hidden','true');
            const status=document.createElement('p');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
            panel.append(spinner,status);overlay.append(panel);document.body.append(overlay);overlay.addEventListener('cancel',e=>e.preventDefault());overlay.showModal();
            let completed=0, count=0;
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
                for(const block of blocks) {
                    status.textContent=`${label('working')} ${completed+1} / ${blocks.length}`;
                    const view=views.get(block.chapter)?.editor.view;
                    const snapshot=editorHtml(view);
                    const response=await fetch(`/api/books/${bookId}/translation-review`,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({chapter_id:Number(block.chapter),block:block.number,model:selectedModel,prompt:reviewPrompt,target_html:storedHtml.get(block.chapter)})});
                    const data=await response.json(); if(!response.ok) throw new Error(data.message || label('error'));
                    if(editorHtml(view)!==snapshot) throw new Error(label('changed'));
                    const container=document.createElement('div'); container.innerHTML=data.target_content;
                    const doc=PMParser.fromSchema(view.state.schema).parse(container);
                    view.dispatch(view.state.tr.replaceWith(0,view.state.doc.content.size,doc.content).setMeta('addToHistory',false).setMeta('review-server-applied',true));
                    storedHtml.set(block.chapter,data.target_content); completed++;count+=data.reviews.length;
                }
                window.showAlert(`${label('finished')} ${completed} ${label('blocks')}, ${count} ${label('notes')}.`);
            } catch(e) {window.showAlert(`${e.message}\n${label('partial')} ${completed} / ${blocks.length}.`);}
            finally {overlay.close();overlay.remove();setupEditorialReviews(bookId,views);chosen=[];}
        };
    },{signal});
}
