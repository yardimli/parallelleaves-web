export const checkpointKey = bookId => `parallel-leaves.translation-review.run.v1.${bookId}`;
export function readCheckpoint(bookId) {
    try {
        const data=JSON.parse(localStorage.getItem(checkpointKey(bookId)));
        return data && typeof data.completed==='object' && data.completed && typeof data.model==='string' && typeof data.prompt==='string' ? data : null;
    } catch { return null; }
}
export function saveCheckpoint(bookId, data) { localStorage.setItem(checkpointKey(bookId), JSON.stringify(data)); }
export function plainReviewText(html) {
    const div=document.createElement('div'); div.innerHTML=html.replace(/<br\s*\/?>|<\/(?:p|div|li|h[1-6])>/gi,'\n');
    return div.textContent.replace(/\[\[![A-Za-z0-9_-]+\]\]/g,'').replace(/\s+/g,' ').trim();
}
export function splitReviewBlocks(html) {
    return [...plainReviewText(html).matchAll(/\[\[#(\d+)\]\]([\s\S]*?)\{\{#\1\}\}/g)].map(m=>({number:Number(m[1]),text:m[2].trim()}));
}
export async function reviewQueue(views, htmlForView) {
    const queue=[];
    for (const node of document.querySelectorAll('#js-source-column-container .source-content-readonly')) {
        const chapter=node.closest('[data-chapter-id]').dataset.chapterId;
        const view=views.get(chapter)?.editor.view;
        if (!view) throw new Error('A chapter is not loaded. Refresh before reviewing the whole book.');
        const targets=new Map(splitReviewBlocks(htmlForView(view)).map(b=>[b.number,b.text]));
        for (const source of splitReviewBlocks(node.innerHTML)) {
            const target=targets.get(source.number);
            if (!source.text || !target) continue;
            const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([source.text,target])));
            queue.push({chapter,number:source.number,key:`${chapter}:${source.number}`,words:source.text.split(/\s+/u).length,hash:[...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('')});
        }
    }
    return queue;
}
export function groupReviewBatches(blocks, limit=5000) {
    const batches=[];let batch=[],words=0;
    for (const block of blocks) {
        if (batch.length && (words+block.words>limit || batch.length>=100)) {batches.push(batch);batch=[];words=0;}
        batch.push(block);words+=block.words;
    }
    if(batch.length)batches.push(batch);
    return batches;
}
