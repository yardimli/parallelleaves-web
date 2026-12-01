import {removeEditorialReview} from './chapter-editor.js';
import {t} from '../i18n.js';
let dispose = () => {};
const label = key => t(`editor.editorialReviews.${key}`);

export function setupEditorialReviews(bookId, editorViews) {
    dispose();
    const column = document.getElementById('editorial-reviews-column');
    if (!column) return;
    const list = document.getElementById('editorial-review-list');
    const status = document.getElementById('editorial-review-status');
    const filter = document.getElementById('editorial-review-filter');
    const controller = new AbortController();
    dispose = () => controller.abort();
    let reviews = [], activeKey = null;
    const endpoint = `/api/books/${encodeURIComponent(bookId)}/editorial-reviews`;
    const element = (tag, text, className = '') => {
        const node = document.createElement(tag);
        if (text != null) node.textContent = text;
        node.className = className;
        return node;
    };
    function locate(review) {
        activeKey = review.review_key;
        for (const [id, info] of editorViews) {
            const view=info.editor?.view;
            if(view) view.dispatch(view.state.tr.setMeta('editorial-location', String(id) === String(review.chapter_id) ? activeKey : null));
        }
        document.querySelectorAll('#js-source-column-container .editorial-location').forEach(node => node.classList.remove('editorial-location'));
        const selector = `[data-review-id="${CSS.escape(review.review_key)}"]`;
        const source = document.querySelector('#js-source-column-container ' + selector);
        const target = editorViews.get(String(review.chapter_id))?.mount?.querySelector(selector);
        for (const node of [source, target]) {
            if (!node) continue;
            const paragraph = node.closest('p,li,blockquote') || node;
            if (node === source) paragraph.classList.add('editorial-location');
            node.scrollIntoView({block:'center', behavior:'smooth'});
        }
        status.textContent = source && target ? '' : label('missingAnchor');
        list.querySelectorAll('[data-review-key]').forEach(node => node.classList.toggle('is-active', node.dataset.reviewKey === activeKey));
    }
    function render() {
        list.replaceChildren();
        const visible = reviews.filter(r => filter.value === 'all' || r.status === filter.value);
        status.textContent = `${visible.length} / ${reviews.length}`;
        if (!visible.length) list.append(element('p', label('empty'), 'text-sm py-4'));
        for (const review of visible) {
            const card = element('article', null, 'editorial-review-card' + (activeKey === review.review_key ? ' is-active' : ''));
            card.dataset.reviewKey = review.review_key;
            const jump = element('button', `${label('locate')} · ${review.review_key}`, 'btn btn-ghost btn-sm h-auto text-left');
            jump.type = 'button'; jump.addEventListener('click', () => locate(review));
            card.append(jump, element('p', review.note, 'text-sm whitespace-pre-wrap'));
            const details = element('details'); details.append(element('summary', label('originalQuotes')));
            if (review.source_quote) details.append(element('p', review.source_quote, 'text-sm whitespace-pre-wrap'));
            if (review.target_quote) details.append(element('p', review.target_quote, 'text-sm whitespace-pre-wrap'));
            card.append(details);
            const save = element('button', label('completeDelete'), 'btn btn-sm mt-2');
            save.type = 'button';
            save.addEventListener('click', async () => {
                if (!window.confirm(label('confirmDelete'))) return;
                save.disabled = true;
                try {
                    const response = await fetch(`${endpoint}/${encodeURIComponent(review.review_key)}`, {
                        method:'DELETE', signal:controller.signal,
                        headers:{'Content-Type':'application/json', Accept:'application/json'},
                        body:JSON.stringify({confirmed:true})
                    });
                    const data = await response.json();
                    if (!response.ok) throw new Error(data.message || label('deleteError'));
                    // Update existing editor documents, preserving unsaved prose and selection.
                    for (const info of editorViews.values()) {
                        if (info.editor?.view) removeEditorialReview(info.editor.view, review.review_key);
                    }
                    const source = document.getElementById('js-source-column-container');
                    const marker = `[[!${review.review_key}]]`;
                    // Text-node edits also cover source paragraphs currently being edited.
                    const walker = document.createTreeWalker(source, NodeFilter.SHOW_TEXT);
                    const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
                    for (const node of nodes) if (node.data.includes(marker)) node.data = node.data.split(marker).join('');
                    source.querySelectorAll(`[data-review-id="${CSS.escape(review.review_key)}"]`).forEach(node => node.remove());
                    if (activeKey === review.review_key) {
                        activeKey = null;
                        source.querySelectorAll('.editorial-location').forEach(node => node.classList.remove('editorial-location'));
                    }
                    reviews = reviews.filter(r => r.review_key !== review.review_key);
                    render();
                } catch (error) {
                    if (error.name !== 'AbortError') status.textContent = error.message;
                    save.disabled = false;
                }
            });
            card.append(save); list.append(card);
        }
    }
    filter.addEventListener('change', render, {signal:controller.signal});
    function markerClick(event) {
        if (event.type === 'keydown' && !['Enter', ' '].includes(event.key)) return;
        const marker = event.target.closest?.('[data-review-id]');
        if (!marker) return;
        const review = reviews.find(r => r.review_key === marker.dataset.reviewId);
        if (!review) return;
        event.preventDefault();
        activeKey = review.review_key;
        if (filter.value !== 'all' && filter.value !== review.status) filter.value = 'all';
        render(); locate(review);
        list.querySelector(`[data-review-key="${CSS.escape(activeKey)}"]`)?.scrollIntoView({block:'center', behavior:'smooth'});
    }
    document.addEventListener('click', markerClick, {signal:controller.signal});
    document.addEventListener('keydown', markerClick, {signal:controller.signal});
    list.replaceChildren(); status.textContent = label('loading');
    fetch(endpoint, {headers:{Accept:'application/json'}, signal:controller.signal})
        .then(async response => {
            const data = await response.json();
            if (!response.ok) throw new Error(data.message || label('loadError'));
            reviews = data.reviews; render();
        })
        .catch(error => { if (error.name !== 'AbortError') status.textContent = error.message; });
}
