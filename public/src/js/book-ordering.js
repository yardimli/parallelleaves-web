export function setupBookOrdering(list, {label, onOrder, onError}) {
    let drag = null, saving = false, suppressClickUntil = 0, frame = null;
    const status = document.createElement('p');
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    status.className = 'text-sm text-base-content/70';
    list.before(status);
    const cards = () => Array.from(list.children).filter(node => node.matches('[data-book-id]'));
    const ids = () => cards().map(node => node.dataset.bookId);
    const restore = order => {
        const map = new Map(cards().map(node => [node.dataset.bookId, node]));
        order.forEach(id => { if (map.has(id)) list.append(map.get(id)); });
    };
    async function persist(before) {
        const after = ids();
        if (after.join(',') === before.join(',')) return;
        saving = true; status.textContent = label('saving');
        try {
            const response = await fetch('/api/books/reorder', {
                method:'POST', headers:{'Content-Type':'application/json', Accept:'application/json'},
                body:JSON.stringify({book_ids:after.map(Number)})
            });
            const data = await response.json();
            if (!response.ok || !data.success) throw new Error(data.message || label('error'));
            onOrder(after); status.textContent = label('saved');
        } catch (error) {
            restore(before); status.textContent = label('error'); onError(error.message);
        } finally { saving = false; }
    }
    function position() {
        if (!drag?.active) return;
        const target = document.elementFromPoint(drag.x, drag.y)?.closest('[data-book-id]');
        if (target && target.parentElement === list && target !== drag.card) {
            const rect = target.getBoundingClientRect();
            list.insertBefore(drag.card, drag.y < rect.top + rect.height / 2 ? target : target.nextSibling);
        }
    }
    function autoScroll() {
        if (!drag?.active) return;
        const edge = 70;
        const speed = drag.y < edge ? -12 : drag.y > window.innerHeight - edge ? 12 : 0;
        if (speed) { window.scrollBy(0, speed); position(); }
        frame = requestAnimationFrame(autoScroll);
    }
    function finish(cancel = false) {
        if (!drag) return;
        const old = drag; drag = null;
        if (frame) cancelAnimationFrame(frame);
        old.card.style.opacity = ''; old.card.style.outline = '';
        old.handle.style.cursor = 'grab';
        if (old.handle.hasPointerCapture(old.pointerId)) old.handle.releasePointerCapture(old.pointerId);
        if (!old.active) return;
        suppressClickUntil = Date.now() + 500;
        if (cancel) restore(old.before); else void persist(old.before);
    }
    list.addEventListener('click', event => {
        if (Date.now() < suppressClickUntil) { event.preventDefault(); event.stopImmediatePropagation(); }
    }, true);
    list.addEventListener('dragstart', event => { if (event.target.closest('figure')) event.preventDefault(); });
    list.addEventListener('pointerdown', event => {
        const handle = event.target.closest('figure');
        const card = handle?.closest('[data-book-id]');
        if (!card || card.parentElement !== list || event.button !== 0 || event.isPrimary === false || drag || saving) return;
        drag = {handle, card, pointerId:event.pointerId, startX:event.clientX, startY:event.clientY, x:event.clientX, y:event.clientY, active:false, before:ids()};
        // Capture only after movement: an ordinary cover click still opens the book.
    });
    document.addEventListener('pointermove', event => {
        if (!drag || event.pointerId !== drag.pointerId) return;
        drag.x = event.clientX; drag.y = event.clientY;
        if (!drag.active && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 8) return;
        if (!drag.active) {
            drag.active = true; drag.handle.setPointerCapture(event.pointerId);
            drag.handle.style.cursor = 'grabbing'; drag.card.style.opacity = '.65';
            drag.card.style.outline = '2px solid currentColor';
            frame = requestAnimationFrame(autoScroll);
        }
        event.preventDefault(); position();
    }, {passive:false});
    document.addEventListener('pointerup', event => { if (drag?.pointerId === event.pointerId) finish(); });
    document.addEventListener('pointercancel', event => { if (drag?.pointerId === event.pointerId) finish(true); });
    window.addEventListener('blur', () => finish(true));
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && drag) { event.preventDefault(); finish(true); } });
    list.addEventListener('keydown', event => {
        const handle = event.target.closest('figure');
        if (!handle || saving || drag || !event.altKey || !['ArrowUp','ArrowDown'].includes(event.key)) return;
        event.preventDefault(); const card = handle.closest('[data-book-id]'), before = ids();
        if (event.key === 'ArrowUp' && card.previousElementSibling) list.insertBefore(card, card.previousElementSibling);
        if (event.key === 'ArrowDown' && card.nextElementSibling) list.insertBefore(card.nextElementSibling, card);
        handle.focus(); void persist(before);
    });
    return {
        get busy() { return Boolean(drag) || saving; },
        prepare(card) {
            const handle = card.querySelector('figure'); if (!handle) return;
            handle.tabIndex = 0; handle.title = label('hint'); handle.setAttribute('aria-label', label('hint'));
            handle.style.cursor = 'grab'; handle.style.touchAction = 'none'; handle.style.userSelect = 'none';
            handle.querySelectorAll('img').forEach(image => { image.draggable = false; });
        }
    };
}
