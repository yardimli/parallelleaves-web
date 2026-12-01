import {EditorState, Plugin, TextSelection} from 'prosemirror-state';
import {EditorView, Decoration, DecorationSet} from 'prosemirror-view';
import {DOMParser, DOMSerializer, Fragment, Schema} from 'prosemirror-model';
import {history, undo, redo} from 'prosemirror-history';
import {keymap} from 'prosemirror-keymap';
import {baseKeymap, toggleMark, setBlockType, wrapIn, lift} from 'prosemirror-commands';
import {wrapInList, liftListItem} from 'prosemirror-schema-list';
import {schema as basicSchema} from 'prosemirror-schema-basic';
import {addListNodes} from 'prosemirror-schema-list';
import {createShortcutKeymap} from './editor-shortcuts.js';

const debounce = (func, delay) => {
	let timeout;
	return function (...args) {
		const context = this;
		clearTimeout(timeout);
		timeout = setTimeout(() => func.apply(context, args), delay);
	};
};

// --- ProseMirror Schema Definition
const highlightMarkSpec = (colorClass) => {
	return {
		attrs: {},
		parseDOM: [{tag: `span.${colorClass}`}],
		toDOM: () => ['span', {class: colorClass}, 0],
	};
};

const nodes = basicSchema.spec.nodes.update('blockquote', {
	content: 'paragraph+',
	group: 'block',
	defining: true,
	parseDOM: [{tag: 'blockquote'}],
	toDOM() {
		return ['blockquote', 0];
	},
});

// Remember deleted keys in editor state so undo/paste cannot resurrect a removed review.
function stripDeletedReviewMarkers(state, keys) {
    const ranges = [];
    state.doc.descendants((node, pos) => {
        if (!node.isTextblock) return;
        const text = node.textBetween(0, node.content.size, '', '\ufffc');
        for (const match of text.matchAll(/\[\[!([A-Za-z0-9][A-Za-z0-9_-]{0,63})\]\]/g)) {
            if (keys.has(match[1])) ranges.push([pos + 1 + match.index, pos + 1 + match.index + match[0].length]);
        }
        return false;
    });
    const tr = state.tr;
    for (const [from, to] of ranges.reverse()) tr.delete(from, to);
    return tr;
}
export function removeEditorialReview(view, key) {
    view.dispatch(stripDeletedReviewMarkers(view.state, new Set([key]))
        .setMeta('editorial-remove', key).setMeta('addToHistory', false));
}
const editorialPlugin = new Plugin({
    state: {
        init: () => ({active:null, removed:new Set()}),
        apply(tr, value) {
            const key = tr.getMeta('editorial-remove');
            const removed = key ? new Set([...value.removed, key]) : value.removed;
            let active = tr.getMeta('editorial-location') !== undefined ? tr.getMeta('editorial-location') : value.active;
            if (removed.has(active)) active = null;
            return {active, removed};
        }
    },
    appendTransaction(transactions, oldState, state) {
        const tr = stripDeletedReviewMarkers(state, editorialPlugin.getState(state).removed);
        return tr.docChanged ? tr.setMeta('addToHistory', false) : null;
    },
    props: {decorations(state) {
        const marks = [], {active} = editorialPlugin.getState(state);
        state.doc.descendants((node, pos) => {
            if (active && node.isTextblock && node.textContent.includes(`[[!${active}]]`)) marks.push(Decoration.node(pos,pos+node.nodeSize,{class:'editorial-location'}));
            if (!node.isText) return;
            for (const match of node.text.matchAll(/\[\[!([A-Za-z0-9][A-Za-z0-9_-]{0,63})\]\]/g)) {
                marks.push(Decoration.inline(pos + match.index, pos + match.index + match[0].length,
                    {class:'editorial-marker', 'data-review-id':match[1], role:'button', tabindex:'0'}));
            }
        });
        return DecorationSet.create(state.doc, marks);
    }}
});

const schema = new Schema({
	nodes: addListNodes(nodes, 'paragraph+', 'block'),
	marks: {
		link: {
			attrs: {href: {}, title: {default: null}},
			inclusive: false,
			parseDOM: [{
				tag: 'a[href]',
				getAttrs: dom => ({href: dom.getAttribute('href'), title: dom.getAttribute('title')})
			}],
			toDOM: node => ['a', node.attrs, 0],
		},
		em: {
			parseDOM: [{tag: 'i'}, {tag: 'em'}, {style: 'font-style=italic'}],
			toDOM: () => ['em', 0],
		},
		strong: {
			parseDOM: [
				{tag: 'strong'},
				{tag: 'b', getAttrs: node => node.style.fontWeight !== 'normal' && null},
				{style: 'font-weight', getAttrs: value => /^(bold(er)?|[5-9]\d{2,})$/.test(value) && null},
			],
			toDOM: () => ['strong', 0],
		},
		code: {
			parseDOM: [{tag: 'code'}],
			toDOM: () => ['code', 0],
		},
		underline: {
			parseDOM: [{tag: 'u'}, {style: 'text-decoration=underline'}],
			toDOM: () => ['u', 0],
		},
		strike: {
			parseDOM: [{tag: 's'}, {tag: 'del'}, {style: 'text-decoration=line-through'}],
			toDOM: () => ['s', 0],
		},
		highlight_yellow: highlightMarkSpec('highlight-yellow'),
		highlight_green: highlightMarkSpec('highlight-green'),
		highlight_blue: highlightMarkSpec('highlight-blue'),
		highlight_red: highlightMarkSpec('highlight-red'),
		ai_suggestion: {
			parseDOM: [{tag: 'span.ai-suggestion'}],
			toDOM: () => ['span', {class: 'ai-suggestion'}, 0],
		},
	},
});

/** Mount an independent ProseMirror chapter editor in the current document. */
export function createChapterEditor(mount, emit) {
	let editorView;
	let chapterId;
	let field;
	let hasSourceSelection = false;
	let floatingTranslateBtn = null;
	let localSearchMatches = []; // State for local search match positions {from, to}
	let localSearchReplaceMatches = []; // State for local search & replace match positions

	function applySpellcheckLanguage(lang) {
		const enabled = Boolean(lang);
		mount.lang = lang || '';
		mount.spellcheck = enabled;
		const editorDom = editorView?.dom;
		if (editorDom) {
			editorDom.setAttribute('spellcheck', enabled ? 'true' : 'false');
			if (enabled) {
				editorDom.setAttribute('lang', lang);
			} else {
				editorDom.removeAttribute('lang');
			}
		}
	}

	// ProseMirror plugin to manage search result decorations.
	const searchPlugin = new Plugin({
		state: {
			init() {
				return DecorationSet.empty;
			},
			apply(tr, value) {
				// Get metadata from the transaction. If it's a search transaction, update the decorations.
				const meta = tr.getMeta('search');
				if (meta) {
					return meta.decorations;
				}
				// If the document changed, map the decorations to their new positions.
				if (tr.docChanged) {
					return value.map(tr.mapping, tr.doc);
				}
				return value;
			},
		},
		props: {
			// This tells the editor to draw the decorations from our plugin's state.
			decorations(state) {
				return this.getState(state);
			},
		},
	});

	const searchReplacePlugin = new Plugin({
		state: {
			init() {
				return DecorationSet.empty;
			},
			apply(tr, value) {
				const meta = tr.getMeta('search-replace');
				if (meta) {
					return meta.decorations;
				}
				if (tr.docChanged) {
					return value.map(tr.mapping, tr.doc);
				}
				return value;
			},
		},
		props: {
			decorations(state) {
				return this.getState(state);
			},
		},
	});


	/**
	 * Emits an editor event to the host page.
	 * @param {string} type - The message type.
	 * @param {object} [payload] - The message payload.
	 */
	const postToParent = (type, payload) => {
		if (type === 'scrollToCoordinates') payload = {...payload, top: payload.top - mount.getBoundingClientRect().top};
		emit(type, payload);
	};

	const debouncedLogEdit = debounce(() => {
		if (!editorView) return;

		const {doc, selection} = editorView.state;
		const cursorPos = selection.from;
		const markerRegex = /(\[\[#(\d+)\]\])|(\{\{#(\d+)\}\})/g;

		const markers = [];
		doc.descendants((node, pos) => {
			if (!node.isText) return;
			let match;
			while ((match = markerRegex.exec(node.text)) !== null) {
				const number = match[2] || match[4];
				const type = match[1] ? 'opening' : 'closing';
				markers.push({
					number: parseInt(number, 10),
					type: type,
					from: pos + match.index,
					to: pos + match.index + match[0].length
				});
			}
		});

		if (markers.length === 0) return;

		markers.sort((a, b) => a.from - b.from);

		let lastOpening = null;
		for (const marker of markers) {
			if (marker.type === 'opening' && marker.to <= cursorPos) {
				lastOpening = marker;
			}
		}

		let firstClosing = null;
		if (lastOpening) {
			for (const marker of markers) {
				if (marker.from >= cursorPos && marker.type === 'closing' && marker.number === lastOpening.number) {
					firstClosing = marker;
					break;
				}
			}
		}

		if (lastOpening && firstClosing) {
			const contentFragment = doc.slice(lastOpening.to, firstClosing.from);
			// Using textBetween on the fragment content to get plain text
			const contentText = contentFragment.content.textBetween(0, contentFragment.content.size, ' ').trim();

			const wordCount = contentText.split(/\s+/).filter(Boolean).length;
			if (wordCount > 1500) {
				console.log(`Skipping log for marker #${lastOpening.number}, word count (${wordCount}) exceeds 1500.`);
				return;
			}
		}
	}, 10000); // 10-second debounce

	/**
	 * Extracts the relevant state for the toolbar from the editor state.
	 * @param {EditorState} state - The ProseMirror editor state.
	 * @returns {object} A plain object representing the toolbar's state.
	 */
	const getToolbarState = (state) => {
		const {$from, from, to, empty} = state.selection;
		const {schema} = state;

		const isMarkActive = (type) => {
			if (!type) return false;
			if (empty) return !!(state.storedMarks || $from.marks()).some(mark => mark.type === type);
			return state.doc.rangeHasMark(from, to, type);
		};

		const isNodeActive = (type) => {
			for (let i = $from.depth; i > 0; i--) {
				if ($from.node(i).type === type) return true;
			}
			return false;
		};

		const parent = $from.parent;
		let headingLevel = 0;
		if (parent.type.name === 'heading') {
			headingLevel = parent.attrs.level;
		}

		return {
			canUndo: undo(state),
			canRedo: redo(state),
			isTextSelected: !empty,
			activeMarks: Object.keys(schema.marks).filter(markName => isMarkActive(schema.marks[markName])),
			activeNodes: Object.keys(schema.nodes).filter(nodeName => isNodeActive(schema.nodes[nodeName])),
			headingLevel: headingLevel,
			selectionText: state.doc.textBetween(from, to, ' '),
		};
	};

	const getSelectedText = (state) => {
		const {from, to, empty} = state.selection;
		return empty ? '' : state.doc.textBetween(from, to, ' ').trim();
	};

	/**
	 * Creates and manages the floating translate button.
	 * It appears next to an empty paragraph when there is a source selection.
	 * @param {EditorView} view - The ProseMirror editor view.
	 */
	function manageFloatingButton(view) {
		// Always remove the existing button before deciding to show a new one
		if (floatingTranslateBtn) {
			floatingTranslateBtn.remove();
			floatingTranslateBtn = null;
		}

		const {state} = view;
		const {selection} = state;

		// Conditions to show the button: cursor must be in one spot (not a selection),
		// and there must be a text selection in the source pane.
		if (!selection.empty || !hasSourceSelection) return;

		const {$from} = selection;
		const parentNode = $from.parent;

		// Only show for empty paragraphs
		if (parentNode.type.name === 'paragraph' && parentNode.content.size === 0) {
			const pos = $from.pos;
			const coords = view.coordsAtPos(pos);

			floatingTranslateBtn = document.createElement('button');
			floatingTranslateBtn.className = 'floating-translate-btn';
			floatingTranslateBtn.innerHTML = '<i class="bi bi-translate"></i>';
			floatingTranslateBtn.title = 'Translate selected source text here'; // TODO: i18n
			mount.appendChild(floatingTranslateBtn);

			// Position the button to the left of the cursor, vertically centered
			floatingTranslateBtn.style.position = 'absolute';
			floatingTranslateBtn.style.left = `${coords.left - mount.getBoundingClientRect().left + 10}px`;
			floatingTranslateBtn.style.top = `${coords.top - mount.getBoundingClientRect().top}px`;

			// Use mousedown to prevent the editor from losing focus, which would hide the button
			floatingTranslateBtn.addEventListener('mousedown', (e) => {
				e.preventDefault();
				postToParent('requestTranslation', {from: pos, to: pos});
				if (floatingTranslateBtn) {
					floatingTranslateBtn.remove();
					floatingTranslateBtn = null;
				}
			});
		}
	}

	/**
	 * Creates and initializes the ProseMirror editor view.
	 * @param {HTMLElement} mount - The element to mount the editor in.
	 * @param {object} config - The initialization configuration.
	 */
	function createEditorView(mount, config) {
		const {initialHtml, isEditable, chapterId: id, field: fieldName, i18n} = config;
		chapterId = id;
		field = fieldName;

		const editorPlugin = new Plugin({
			props: {
				editable: () => isEditable,
				handleDOMEvents: {
					focus(view) {
						postToParent('editorFocused', {
							chapterId,
							state: getToolbarState(view.state),
							selectedText: getSelectedText(view.state)
						});
					},
					blur(view) {
						// Use a timeout to allow a click on the floating button to register before it's removed
						setTimeout(() => {
							if (document.activeElement !== floatingTranslateBtn && floatingTranslateBtn) {
								floatingTranslateBtn.remove();
								floatingTranslateBtn = null;
							}
						}, 100);
						postToParent('editorBlurred', {chapterId});
					},
				},
				handleClick(view, pos, event) {
					manageFloatingButton(view);

					const resolvedPos = view.state.doc.resolve(pos);
					const parentNode = resolvedPos.parent;
					const offsetInParent = resolvedPos.parentOffset;

					if (parentNode.isTextblock) {
						const textContent = parentNode.textContent;
						const markerRegex = /(\[\[#(\d+)\]\])|(\{\{#(\d+)\}\})/g;
						let match;

						while ((match = markerRegex.exec(textContent)) !== null) {
							const matchStart = match.index;
							const matchEnd = matchStart + match[0].length;

							if (offsetInParent >= matchStart && offsetInParent <= matchEnd) {
								const markerId = match[2] || match[4];
								const markerType = match[1] ? 'opening' : 'closing';

								postToParent('markerClicked', {markerId, markerType});
								break;
							}
						}
					}

					return false;
				}
			},
		});

		const doc = DOMParser.fromSchema(schema).parse(document.createRange().createContextualFragment(initialHtml || ''));

		editorView = new EditorView(mount, {
			state: EditorState.create({
				doc: doc,
				plugins: [
					history(),
                    editorialPlugin,
					keymap({'Mod-z': undo, 'Mod-y': redo}),
					keymap(baseKeymap),
					createShortcutKeymap(postToParent),
					editorPlugin,
					searchPlugin,
					searchReplacePlugin
				],
			}),

			dispatchTransaction(transaction) {
				const previousDoc = this.state.doc;
				const newState = this.state.apply(transaction);
				this.updateState(newState);

				if (isEditable && !previousDoc.eq(newState.doc) && !transaction.getMeta('review-server-applied')) {
					// This block handles auto-saving
					const serializer = DOMSerializer.fromSchema(this.state.schema);
					const fragment = serializer.serializeFragment(this.state.doc.content);
					const tempDiv = document.createElement('div');
					tempDiv.appendChild(fragment);
					postToParent('contentChanged', {chapterId, field, value: tempDiv.innerHTML});

					debouncedLogEdit();
				}

				if (transaction.selectionSet || transaction.docChanged) {
					postToParent('stateUpdate', {
						chapterId,
						state: getToolbarState(this.state),
						selectedText: getSelectedText(this.state)
					});
				}


				manageFloatingButton(this);
			},
		});

	}

	/**
	 * Executes a formatting or editor command received from the host page.
	 * @param {object} payload - The command details.
	 */
	function executeCommand({command, attrs}) {
		if (!editorView) return;
		const {state, dispatch} = editorView;
		const {schema} = state;
		let cmd;

		switch (command) {
			case 'undo':
				undo(state, dispatch);
				break;
			case 'redo':
				redo(state, dispatch);
				break;
			case 'bold':
				cmd = toggleMark(schema.marks.strong);
				break;
			case 'italic':
				cmd = toggleMark(schema.marks.em);
				break;
			case 'underline':
				cmd = toggleMark(schema.marks.underline);
				break;
			case 'strike':
				cmd = toggleMark(schema.marks.strike);
				break;
			case 'blockquote':
				cmd = state.selection.$from.depth > 1 && state.selection.$from.node(-1).type === schema.nodes.blockquote ? lift : wrapIn(schema.nodes.blockquote);
				break;
			case 'bullet_list':
				cmd = liftListItem(schema.nodes.list_item)(state) ? liftListItem(schema.nodes.list_item) : wrapInList(schema.nodes.bullet_list);
				break;
			case 'ordered_list':
				cmd = liftListItem(schema.nodes.list_item)(state) ? liftListItem(schema.nodes.list_item) : wrapInList(schema.nodes.ordered_list);
				break;
			case 'horizontal_rule':
				dispatch(state.tr.replaceSelectionWith(schema.nodes.horizontal_rule.create()));
				break;
			case 'heading':
				cmd = (attrs.level === 0) ? setBlockType(schema.nodes.paragraph) : setBlockType(schema.nodes.heading, {level: attrs.level});
				break;
			case 'highlight':
				let tr = state.tr;
				const {from, to} = state.selection;
				Object.keys(schema.marks).forEach(markName => {
					if (markName.startsWith('highlight_')) tr = tr.removeMark(from, to, schema.marks[markName]);
				});
				if (attrs.color !== 'transparent') {
					const markType = schema.marks[`highlight_${attrs.color}`];
					if (markType) tr = tr.addMark(from, to, markType.create());
				}
				dispatch(tr);
				break;
		}

		if (cmd) cmd(state, dispatch);
		editorView.focus();
	}

	// Applies typography styles received from the host page.
	function applyTypography({styleProps, settings}) {
		const root = mount;
		Object.entries(styleProps).forEach(([prop, value]) => {
			root.style.setProperty(prop, value);
		});
	}

	// --- Search functionality using ProseMirror Decorations ---

	/**
	 * Clears all search decorations from the editor.
	 */
	function clearSearchDecorations() {
		localSearchMatches = [];
		const tr = editorView.state.tr.setMeta('search', {decorations: DecorationSet.empty});
		editorView.dispatch(tr);
	}

	/**
	 * Scans the document for a query and applies highlight decorations.
	 * @param {string} query - The text to search for.
	 */
	function performSearch(query) {
		clearSearchDecorations();
		if (!query) return;

		const {doc} = editorView.state;
		const decorations = [];
		const regex = new RegExp(query, 'gi');

		doc.descendants((node, pos) => {
			if (!node.isText) return;

			let match;
			while ((match = regex.exec(node.text)) !== null) {
				const from = pos + match.index;
				const to = from + match[0].length;
				localSearchMatches.push({from, to});
				decorations.push(Decoration.inline(from, to, {class: 'search-highlight'}));
			}
		});

		const decorationSet = DecorationSet.create(doc, decorations);
		const tr = editorView.state.tr.setMeta('search', {decorations: decorationSet});
		editorView.dispatch(tr);

		postToParent('search:results', {chapterId, matchCount: localSearchMatches.length});
	}

	/**
	 * Navigates to a specific search match, highlighting it as active.
	 * @param {number} matchIndex - The index of the match in the localSearchMatches array.
	 * @param {boolean} isActive - Whether to apply the active highlight.
	 */
	function navigateToSearchMatch(matchIndex, isActive) {
		if (!editorView) return;

		// Rebuild all decorations, applying the active class if needed.
		const decorations = localSearchMatches.map((match, i) => {
			const className = (isActive && i === matchIndex)
				? 'search-highlight search-highlight-active'
				: 'search-highlight';
			return Decoration.inline(match.from, match.to, {class: className});
		});

		const decorationSet = DecorationSet.create(editorView.state.doc, decorations);
		const tr = editorView.state.tr.setMeta('search', {decorations: decorationSet});
		editorView.dispatch(tr);

		// If activating a match, scroll it into view and notify the parent.
		if (isActive && localSearchMatches[matchIndex]) {
			const match = localSearchMatches[matchIndex];
			const {from} = match;

			// Create a transaction to scroll the view.
			const scrollTr = editorView.state.tr.scrollIntoView();
			editorView.dispatch(scrollTr);

			// The parent will then use these coordinates to scroll its own container.
			const coords = editorView.coordsAtPos(from);
			postToParent('scrollToCoordinates', {top: coords.top});
		}
	}

	function clearSearchReplaceDecorations() {
		localSearchReplaceMatches = [];
		if (editorView) {
			const tr = editorView.state.tr.setMeta('search-replace', {decorations: DecorationSet.empty});
			editorView.dispatch(tr);
		}
	}

	/**
	 * Main message listener for communication from the host page.
	 */
	function dispatch({type, payload}) {

		switch (type) {
			case 'init':
				createEditorView(mount, payload);
				applySpellcheckLanguage(payload.spellcheckLanguage || '');
				break;
			case 'updateTypography':
				applyTypography(payload);
				break;
			case 'setSpellcheckLanguage':
				applySpellcheckLanguage(payload.lang || '');
				break;
			case 'command':
				executeCommand(payload);
				break;
			case 'sourceSelectionChanged':
				hasSourceSelection = payload.hasSelection;
				// If the source selection is removed, hide the button immediately
				if (!hasSourceSelection && floatingTranslateBtn) {
					floatingTranslateBtn.remove();
					floatingTranslateBtn = null;
				}
				break;

			case 'replaceRange': {
				const {from, to, newContentHtml} = payload;
				const {state, dispatch} = editorView;
				const {schema} = state;

				const tempDiv = document.createElement('div');
				tempDiv.innerHTML = newContentHtml;
				const newFragment = DOMParser.fromSchema(schema).parseSlice(tempDiv).content;
				let tr = state.tr.removeMark(0, state.doc.content.size, schema.marks.ai_suggestion);
				tr = tr.replaceWith(from, to, newFragment);

				let finalTo = from + newFragment.size;

				const mark = schema.marks.ai_suggestion.create();
				tr = tr.addMark(from, finalTo, mark);

				dispatch(tr);

				// Get the FRESH state directly from the view
				const currentState = editorView.state;
				const $replaceStart = currentState.doc.resolve(from);
				const nodeBefore = $replaceStart.parent;

				if (nodeBefore && nodeBefore.type.name === 'paragraph' && nodeBefore.content.size === 0) {
					const paraFrom = from - nodeBefore.nodeSize;
					const paraTo = from;
					if (paraFrom >= 0 && paraTo <= currentState.doc.content.size && paraFrom < paraTo) {

						// Create and dispatch a NEW transaction
						const deleteTr = currentState.tr.delete(paraFrom, paraTo);
						editorView.dispatch(deleteTr);

						finalTo -= nodeBefore.nodeSize;
					}
				}

				const finalRange = {from, to: finalTo};
				const coords = editorView.coordsAtPos(finalTo);
				const mountRect = mount.getBoundingClientRect();
				const endCoords = {top: coords.top - mountRect.top, bottom: coords.bottom - mountRect.top, left: coords.left - mountRect.left, right: coords.right - mountRect.left};
				const suggestionEl = mount.querySelector('.ai-suggestion');
				const suggestionRect = suggestionEl ? suggestionEl.getBoundingClientRect() : null;
				postToParent('replacementComplete', {
					finalRange: finalRange,
					endCoords: endCoords,
					suggestionRect: suggestionRect ? {
						top: suggestionRect.top - mountRect.top,
						right: suggestionRect.right - mountRect.left,
						bottom: suggestionRect.bottom - mountRect.top,
						left: suggestionRect.left - mountRect.left,
						width: suggestionRect.width,
						height: suggestionRect.height
					} : null
				});
				break;
			}

			case 'findAndScrollToText': {
				const {text} = payload;
				if (!editorView || !text) break;

				const {state} = editorView;
				const {doc} = state;
				let foundPos = -1;

				// Iterate through all text nodes in the document to find the marker.
				doc.descendants((node, pos) => {
					if (foundPos !== -1) return false; // Stop searching once found.
					if (node.isText) {
						const index = node.text.indexOf(text);
						if (index !== -1) {
							foundPos = pos + index; // Calculate the absolute position of the text.
						}
					}
					return true;
				});

				if (foundPos !== -1) {
					// Create a selection at the found position to highlight it.
					const tr = state.tr.setSelection(TextSelection.create(doc, foundPos, foundPos + text.length));
					editorView.dispatch(tr);

					// Focus the editor to make the selection visible.
					editorView.focus();
					const {from} = editorView.state.selection;
					const coords = editorView.coordsAtPos(from);

					postToParent('scrollToCoordinates', {top: coords.top});
				}
				break;
			}

			// Handle search commands using ProseMirror decorations.
			case 'search:findAndHighlight': {
				performSearch(payload.query);
				break;
			}
			case 'search:navigateTo': {
				navigateToSearchMatch(payload.matchIndex, payload.isActive);
				break;
			}
			case 'search:clear': {
				clearSearchDecorations();
				break;
			}

			case 'search-replace:find': {
				const {query, caseSensitive} = payload;
				clearSearchReplaceDecorations();
				if (!query) {
					postToParent('search-replace:results', {chapterId, matchCount: 0});
					break;
				}

				const {doc} = editorView.state;
				const decorations = [];
				const flags = caseSensitive ? 'g' : 'gi';
				const regex = new RegExp(query, flags);

				doc.descendants((node, pos) => {
					if (!node.isText) return;
					let match;
					while ((match = regex.exec(node.text)) !== null) {
						const from = pos + match.index;
						const to = from + match[0].length;
						localSearchReplaceMatches.push({from, to});
						decorations.push(Decoration.inline(from, to, {class: 'search-replace-highlight'}));
					}
				});

				const decorationSet = DecorationSet.create(doc, decorations);
				const tr = editorView.state.tr.setMeta('search-replace', {decorations: decorationSet});
				editorView.dispatch(tr);

				postToParent('search-replace:results', {chapterId, matchCount: localSearchReplaceMatches.length});
				break;
			}

			case 'search-replace:navigateTo': {
				const {matchIndex, isActive} = payload;
				if (!editorView) break;

				const decorations = localSearchReplaceMatches.map((match, i) => {
					const className = (isActive && i === matchIndex)
						? 'search-replace-highlight search-replace-highlight-active'
						: 'search-replace-highlight';
					return Decoration.inline(match.from, match.to, {class: className});
				});

				const decorationSet = DecorationSet.create(editorView.state.doc, decorations);
				const tr = editorView.state.tr.setMeta('search-replace', {decorations: decorationSet});
				editorView.dispatch(tr);

				if (isActive && localSearchReplaceMatches[matchIndex]) {
					const {from} = localSearchReplaceMatches[matchIndex];
					editorView.dispatch(editorView.state.tr.scrollIntoView());
					const coords = editorView.coordsAtPos(from);
					postToParent('scrollToCoordinates', {top: coords.top});
				}
				break;
			}

			case 'search-replace:replace': {
				const {matchIndex, replaceText} = payload;
				const match = localSearchReplaceMatches[matchIndex];
				if (!match) break;

				const {from, to} = match;
				const tr = editorView.state.tr.replaceWith(from, to, editorView.state.schema.text(replaceText));
				editorView.dispatch(tr);

				postToParent('search-replace:replaced', {chapterId});
				break;
			}

			case 'search-replace:replaceAll': {
				const {query, replaceText, caseSensitive} = payload;
				let {tr} = editorView.state;
				let replacementsMade = 0;
				const flags = caseSensitive ? 'g' : 'gi';
				const regex = new RegExp(query, flags);

				editorView.state.doc.descendants((node, pos) => {
					if (!node.isText) return true;

					const text = node.text;
					const matchesInNode = [];
					let match;
					while ((match = regex.exec(text)) !== null) {
						matchesInNode.push({
							from: pos + match.index,
							to: pos + match.index + match[0].length,
						});
					}

					for (let i = matchesInNode.length - 1; i >= 0; i--) {
						const {from, to} = matchesInNode[i];
						const mapping = tr.mapping;
						tr.replaceWith(mapping.map(from), mapping.map(to), editorView.state.schema.text(replaceText));
						replacementsMade++;
					}
					return true;
				});

				if (replacementsMade > 0) {
					editorView.dispatch(tr);
				}

				postToParent('search-replace:replacedAll', {chapterId, count: replacementsMade});
				break;
			}

			case 'search-replace:clear': {
				clearSearchReplaceDecorations();
				break;
			}

			case 'focusEditor':
				if (editorView) {
					editorView.focus();
				}
				break;

			case 'triggerTranslate':
				if (floatingTranslateBtn && document.body.contains(floatingTranslateBtn)) {
					const {state} = editorView;
					const {selection} = state;

					if (selection.empty) {
						const {$from} = selection;
						const pos = $from.pos;

						postToParent('requestTranslation', {from: pos, to: pos});

						floatingTranslateBtn.remove();
						floatingTranslateBtn = null;
					}
				}
				break;

			case 'setEditable':
				editorView.setProps({editable: () => payload.isEditable});
				break;
			case 'cleanupAiSuggestion': {
				const {tr} = editorView.state;
				tr.removeMark(0, editorView.state.doc.content.size, schema.marks.ai_suggestion);
				editorView.dispatch(tr);
				editorView.focus();
				break;
			}
			case 'discardAiSuggestion': {
				const {from, to, originalFragmentJson} = payload;
				const originalFragment = Fragment.fromJSON(schema, originalFragmentJson);

				let tr = editorView.state.tr.replaceWith(from, to, originalFragment);

				const newTo = from + originalFragment.size;
				tr = tr.setSelection(TextSelection.create(tr.doc, from, newTo));

				editorView.dispatch(tr);
				break;
			}
			case 'setSelection': {
				const {from, to} = payload;
				const tr = editorView.state.tr.setSelection(TextSelection.create(editorView.state.doc, from, to));
				editorView.dispatch(tr);
				break;
			}
			case 'prepareForRephrase': {
				const {state} = editorView;
				const isForRephrase = payload && payload.isRephrase;
				if (isForRephrase && state.selection.empty) {
					postToParent('selectionResponse', null);
					return;
				}

				const {doc, selection} = state;
				const {from, to} = selection;

				const textBefore = doc.textBetween(0, from, ' ');
				const wordsBefore = textBefore.trim().split(/\s+/).slice(-200).join(' ');

				const textAfter = doc.textBetween(to, doc.content.size, ' ');
				const wordsAfter = textAfter.trim().split(/\s+/).slice(0, 200).join(' ');

				postToParent('selectionResponse', {
					from: from,
					to: to,
					originalFragmentJson: doc.slice(from, to).content.toJSON(),
					selectedText: doc.textBetween(from, to, ' '),
					wordsBefore: wordsBefore,
					wordsAfter: wordsAfter
				});
				break;
			}
			case 'prepareForGetFullHtml': {
				if (!editorView) {
					postToParent('fullHtmlResponse', {html: ''});
					return;
				}
				const serializer = DOMSerializer.fromSchema(editorView.state.schema);
				const fragment = serializer.serializeFragment(editorView.state.doc.content);
				const tempDiv = document.createElement('div');
				tempDiv.appendChild(fragment);
				postToParent('fullHtmlResponse', {html: tempDiv.innerHTML});
				break;
			}
			case 'getSelectionText': {
				if (!editorView) {
					postToParent('selectionResponse', {selectedText: ''});
					return;
				}
				const {selection, doc} = editorView.state;
				const selectedText = selection.empty ? '' : doc.textBetween(selection.from, selection.to, ' ');
				postToParent('selectionResponse', {selectedText: selectedText.trim()});
				break;
			}
		}

	}
	return {dispatch, get view() { return editorView; }, destroy() {
		floatingTranslateBtn?.remove();
		editorView?.destroy();
	}};
}
