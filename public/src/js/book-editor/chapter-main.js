import {setupTranslationReview} from './translation-review.js';
import {setupEditorialReviews} from './editorial-reviews.js';
import {createChapterEditor} from './chapter-editor.js';
import {setupTopToolbar, setActiveContentWindow, updateToolbarState} from './toolbar.js';
import {setupPromptEditor, openPromptEditor} from '../prompt-editor.js';
import {
	setupTypographySettings,
	getTypographySettings,
	generateTypographyStyleProperties
} from './typography-settings.js';
import {initI18n, t, applyTranslationsTo} from '../i18n.js';
// MODIFIED: Added htmlToPlainText import to sanitize HTML blocks during diff checks
import {processSourceContentForMarkers, htmlToPlainText} from '../../utils/html-processing.js';
import {initDictionaryModal} from '../dictionary/dictionary-modal.js';
import {initTmModal, openTmModal} from '../translation-memory/tm-modal.js';
import '../modals.js';
import {
	syncChapterScroll,
	scrollToChapter,
	scrollToTargetMarker,
	scrollToSourceMarker,
	setupIntersectionObserver
} from './scroll-sync.js';
import {setupSearch} from './search.js';
import {setupSearchAndReplace} from './search-replace.js';
import {setupSpellcheckDropdown} from './spellcheck.js';
import {handleOpenDictionaryWithSelection} from './dictionary-handler.js';
import {createIframeEditorInterface} from './editor-interface.js';
import {setupShortcuts} from './shortcuts.js';

const debounce = (func, delay) => {
	let timeout;
	const debounced = function (...args) {
		const context = this;
		clearTimeout(timeout);
		timeout = setTimeout(() => func.apply(context, args), delay);
	};
	
	debounced.cancel = () => {
		clearTimeout(timeout);
	};
	
	return debounced;
};

// --- State Management ---
let activeChapterId = null;
const chapterEditorViews = new Map();
let currentSourceSelection = {text: '', hasSelection: false, range: null};
let currentTargetSelection = {text: '', hasSelection: false};
let lastBroadcastedSourceSelectionState = false;
let viewInitialized = false;
let viewInitializing = false;
let activeEditor = null; // Command endpoint of the currently focused chapter editor.
let searchResultHandler = null; // Callback for chapter search results.
let searchReplaceResultHandler = null;
let lastFocusedSourceEditor = null;
let targetEditCount = 0;
let isTargetEditorPointerDown = false;

// NEW SECTION START: Translation memory processing now runs from backend-detected pending blocks.
let isTmUpdateActive = false;
let bookSourceLanguage = 'Source';
let bookTargetLanguage = 'Translation';
// NEW SECTION END

function isTargetEditorElement(element) {
	return Boolean(element?.closest?.('.js-target-content-editable'));
}

function shouldPreserveSourceSelectionForTargetEditor() {
	return currentSourceSelection.hasSelection && (isTargetEditorPointerDown || isTargetEditorElement(document.activeElement));
}

function broadcastSourceSelectionState(hasSelection) {
	if (hasSelection === lastBroadcastedSourceSelectionState) return;
	lastBroadcastedSourceSelectionState = hasSelection;
	chapterEditorViews.forEach(viewInfo => {
		if (viewInfo.isReady) {
			viewInfo.contentWindow.postMessage({
				type: 'sourceSelectionChanged',
				payload: {hasSelection}
			}, window.location.origin);
		}
	});
}

// Sanitizes and escapes HTML strings for render presentation
function escapeHtml (str) {
	return String(str ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#039;');
}

// LCS-based word comparison engine to highlight modified, added, and deleted sentences
function diffWords (oldStr, newStr) {
	const oldArray = (oldStr || '').split(/\s+/).filter(Boolean);
	const newArray = (newStr || '').split(/\s+/).filter(Boolean);
	
	const dp = Array(oldArray.length + 1).fill(0).map(() => Array(newArray.length + 1).fill(0));
	for (let i = 1; i <= oldArray.length; i++) {
		for (let j = 1; j <= newArray.length; j++) {
			if (oldArray[i - 1] === newArray[j - 1]) {
				dp[i][j] = dp[i - 1][j - 1] + 1;
			} else {
				dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
			}
		}
	}
	
	let i = oldArray.length;
	let j = newArray.length;
	const diff = [];
	
	while (i > 0 || j > 0) {
		if (i > 0 && j > 0 && oldArray[i - 1] === newArray[j - 1]) {
			diff.unshift({ type: 'equal', value: oldArray[i - 1] });
			i--;
			j--;
		} else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
			diff.unshift({ type: 'insert', value: newArray[j - 1] });
			j--;
		} else {
			diff.unshift({ type: 'delete', value: oldArray[i - 1] });
			i--;
		}
	}
	
	return diff.map(part => {
		if (part.type === 'insert') {
			return `<ins class="bg-success/20 text-success no-underline px-1 rounded">${escapeHtml(part.value)}</ins>`;
		} else if (part.type === 'delete') {
			return `<del class="bg-error/20 text-error line-through px-1 rounded">${escapeHtml(part.value)}</del>`;
		} else {
			return escapeHtml(part.value);
		}
	}).join(' ');
}

// NEW: Extract marker plain text from HTML content for comparison
function extractMarkersFromHtml (html) {
	const markers = {};
	if (!html) return markers;
	const regex = /\[\[#(\d+)\]\]([\s\S]*?)\{\{#\1\}\}/g;
	let match;
	regex.lastIndex = 0;
	while ((match = regex.exec(html)) !== null) {
		const num = parseInt(match[1], 10);
		markers[num] = htmlToPlainText(match[2]);
	}
	return markers;
}
// NEW SECTION END

function getSearchableSelectionText() {
	return (currentSourceSelection.text || currentTargetSelection.text || '').trim();
}

function updateGoogleSearchButton() {
	const googleSearchBtn = document.getElementById('js-google-search-btn');
	if (googleSearchBtn) {
		googleSearchBtn.disabled = getSearchableSelectionText().length === 0;
	}
}

function showCodexStatus(bookData) {
	const codexStatusEl = document.getElementById('js-codex-status');
	if (!codexStatusEl) return;
	
	const status = bookData.codex_status || 'none';
	const processed = Number(bookData.codex_chunks_processed || 0);
	const total = Number(bookData.codex_chunks_total || 0);
	if (status === 'complete' || (total > 0 && processed >= total)) {
		codexStatusEl.textContent = '';
		return;
	}
	
	if (status === 'generating' && total > 0) {
		codexStatusEl.textContent = `Codex: incomplete (${processed}/${total})`;
	} else if (status === 'error') {
		codexStatusEl.textContent = 'Codex: error';
	} else {
		codexStatusEl.textContent = 'Codex: incomplete';
	}
}

// --- State Accessors and Mutators ---
const getActiveEditor = () => activeEditor;
const getLastFocusedSourceEditor = () => lastFocusedSourceEditor;
const setActiveEditor = (editorWindow) => {
	activeEditor = editorWindow;
};
const setActiveChapterId = (chapterId, callback) => {
	if (chapterId && chapterId !== activeChapterId) {
		activeChapterId = chapterId;
		if (callback) callback(activeChapterId);
	}
};

const pendingChapterSaves = new Set();
const debouncedContentSave = debounce(async ({chapterId, field, value}) => {
	if (field === 'target_content') {
		const tempDiv = document.createElement('div');
		tempDiv.innerHTML = value;
		const wordCount = tempDiv.textContent.trim().split(/\s+/).filter(Boolean).length;
		const chapterItem = document.getElementById(`target-chapter-scroll-target-${chapterId}`);
		if (chapterItem) {
			const wordCountEl = chapterItem.querySelector('.js-target-word-count');
			if (wordCountEl) {
				wordCountEl.textContent = `${wordCount.toLocaleString()} ${t('common.words')}`;
			}
		}
	}
	
	try {
		const pending = window.api.updateChapterField({chapterId, field, value});
        pendingChapterSaves.add(pending);
        try { await pending; } finally { pendingChapterSaves.delete(pending); }
	} catch (error) {
		console.error(`[SAVE] Error saving ${field} for chapter ${chapterId}:`, error);
		window.showAlert(t('editor.errorSaveField', {field: field}));
	}
}, 1000);

const debouncedSaveScroll = debounce((bookId, sourceEl, targetEl) => {
	if (!bookId || !sourceEl || !targetEl || viewInitialized === false) return;
	const positions = {
		source: sourceEl.scrollTop,
		target: targetEl.scrollTop
	};
	localStorage.setItem(`scroll-position-${bookId}`, JSON.stringify(positions));
}, 500);

function restoreScrollPositions(bookId, sourceEl, targetEl) {
	const saved = localStorage.getItem(`scroll-position-${bookId}`);
	if (saved) {
		try {
			const positions = JSON.parse(saved);
			if (positions.source) sourceEl.scrollTop = positions.source;
			if (positions.target) targetEl.scrollTop = positions.target;
			return true;
		} catch (e) {
			console.error('Failed to parse saved scroll positions:', e);
			localStorage.removeItem(`scroll-position-${bookId}`);
		}
	}
	return false;
}

async function renderSourceChapterContent(chapterId, rawHtml) {
	const chapterItem = document.getElementById(`source-chapter-scroll-target-${chapterId}`);
	if (!chapterItem) return;
	const contentContainer = chapterItem.querySelector('.source-content-readonly');
	if (!contentContainer) return;
	contentContainer.innerHTML = processSourceContentForMarkers(rawHtml || '');
}

async function toggleSourceEditMode(chapterId, isEditing) {
	const chapterItem = document.getElementById(`source-chapter-scroll-target-${chapterId}`);
	if (!chapterItem) return;
	
	const actionsContainer = chapterItem.querySelector('.js-source-actions');
	const contentContainer = chapterItem.querySelector('.source-content-readonly');
	if (!actionsContainer || !contentContainer) return;
	
	const editBtn = actionsContainer.querySelector('.js-edit-source-btn');
	const saveBtn = actionsContainer.querySelector('.js-save-source-btn');
	const cancelBtn = actionsContainer.querySelector('.js-cancel-source-btn');
	
	editBtn.classList.toggle('hidden', isEditing);
	saveBtn.classList.toggle('hidden', !isEditing);
	cancelBtn.classList.toggle('hidden', !isEditing);
	
	if (isEditing) {
		const rawContent = await window.api.getRawChapterContent({chapterId, field: 'source_content'});
		contentContainer.contentEditable = true;
		contentContainer.innerHTML = rawContent || '';
		contentContainer.focus();
	} else {
		contentContainer.contentEditable = false;
		const rawContent = await window.api.getRawChapterContent({chapterId, field: 'source_content'});
		await renderSourceChapterContent(chapterId, rawContent);
	}
}

async function saveSourceChanges(chapterId) {
	const chapterItem = document.getElementById(`source-chapter-scroll-target-${chapterId}`);
	if (!chapterItem) return;
	
	const contentContainer = chapterItem.querySelector('.source-content-readonly');
	
	// MODIFIED: Clean up inline 'font-family' property from elements in the source pane before saving to database.
	contentContainer.querySelectorAll('[style]').forEach(el => {
		el.style.removeProperty('font-family');
		if (!el.style.cssText || el.style.cssText.trim() === '') {
			el.removeAttribute('style');
		}
	});
	
	const newContent = contentContainer.innerHTML;
	
	try {
		await window.api.updateChapterField({chapterId, field: 'source_content', value: newContent});
		
		const tempDiv = document.createElement('div');
		tempDiv.innerHTML = newContent;
		const wordCount = tempDiv.textContent.trim().split(/\s+/).filter(Boolean).length;
		const wordCountEl = chapterItem.querySelector('.js-source-word-count');
		if (wordCountEl) {
			wordCountEl.textContent = `${wordCount.toLocaleString()} ${t('common.words')}`;
		}
		
		await toggleSourceEditMode(chapterId, false);
		await renderSourceChapterContent(chapterId, newContent);
	} catch (error) {
		console.error(`[SAVE] Error saving source content for chapter ${chapterId}:`, error);
		window.showAlert(t('editor.errorSaveSource'));
	}
}

function getMarkerNumbers(html) {
	const markerRegex = /(\[\[#(\d+)\]\])|(\{\{#(\d+)\}\})/g;
	const numbers = new Set();
	if (!html) return numbers;
	const matches = [...html.matchAll(markerRegex)];
	matches.forEach(match => numbers.add(parseInt(match[2] || match[4], 10)));
	return numbers;
}

function buildTargetMarkerLocations(chapters) {
	const locations = new Map();
	(chapters || []).forEach(chapter => {
		getMarkerNumbers(chapter.target_content || '').forEach(number => {
			if (!locations.has(number)) locations.set(number, new Set());
			locations.get(number).add(chapter.id.toString());
		});
	});
	return locations;
}

function isTargetSectionEmpty(html) {
	return htmlToPlainText(html || '')
		.replace(/\[\[#\d+\]\]|\{\{#\d+\}\}/g, '')
		.trim() === '';
}

function synchronizeMarkers(rawSourceHtml, rawTargetHtml, chapterId, targetMarkerLocations) {
	const markerRegex = /(\[\[#(\d+)\]\])|(\{\{#(\d+)\}\})/g;
	let sourceHtml = rawSourceHtml || '';
	
	const sourceMarkerNumbers = getMarkerNumbers(sourceHtml);
	if (sourceMarkerNumbers.size === 0) {
		return {cleanedSourceContent: sourceHtml, wasModified: false, misalignedMarkerNumbers: []};
	}
	
	const currentChapterId = chapterId.toString();
	const currentTargetMarkerNumbers = getMarkerNumbers(rawTargetHtml || '');
	const misalignedMarkerNumbers = [];
	let wasModified = false;
	
	sourceMarkerNumbers.forEach(number => {
		if (currentTargetMarkerNumbers.has(number)) return;

		// A translation can accidentally be entered in another target section. Keep
		// its source markers when they exist anywhere in the target manuscript.
		const targetChapterIds = targetMarkerLocations.get(number) || new Set();
		if ([...targetChapterIds].some(targetChapterId => targetChapterId !== currentChapterId)) {
			misalignedMarkerNumbers.push(number);
			return;
		}

		if (targetChapterIds.size === 0) {
			const openingMarkerRegex = new RegExp(`\\[\\[#${number}\\]\\]\\s*`, 'g');
			const closingMarkerRegex = new RegExp(`\\{\\{#${number}\\}\\}\\s*`, 'g');
			const originalSourceHtml = sourceHtml;
			sourceHtml = sourceHtml.replace(openingMarkerRegex, '').replace(closingMarkerRegex, '');
			if (sourceHtml !== originalSourceHtml) {
				wasModified = true;
			}
		}
	});
	
	return {cleanedSourceContent: sourceHtml, wasModified, misalignedMarkerNumbers};
}

function getSectionWarnings(chapters, misalignedChapterIds) {
	const warnings = [];
	if (misalignedChapterIds.size > 0) {
		warnings.push(t('editor.sectionWarnings.misaligned', {count: misalignedChapterIds.size}));
	}

	const sections = chapters || [];
	let lastTranslatedIndex = sections.length - 1;
	while (lastTranslatedIndex >= 0 && isTargetSectionEmpty(sections[lastTranslatedIndex].target_content)) {
		lastTranslatedIndex--;
	}
	// Untranslated sections at the end are normal work in progress.
	const emptyTargetSections = sections.slice(0, Math.max(0, lastTranslatedIndex))
		.filter(chapter => isTargetSectionEmpty(chapter.target_content));
	if (emptyTargetSections.length > 0) {
		warnings.push(t('editor.sectionWarnings.emptyTargets', {count: emptyTargetSections.length}));
	}

	return warnings;
}

async function renderManuscript(bookData) {
	const sourceContainer = document.getElementById('js-source-column-container');
	const targetContainer = document.getElementById('js-target-column-container');
	const sourceFragment = document.createDocumentFragment();
	const targetFragment = document.createDocumentFragment();
	chapterEditorViews.forEach(info => info.editor.destroy());
	chapterEditorViews.clear();
	
	const sourceChapterTpl = document.getElementById('template-editor-source-chapter')?.innerHTML || '';
	const targetChapterTpl = document.getElementById('template-editor-target-chapter')?.innerHTML || '';
	
	const tempDiv = document.createElement('div');
	const chapters = bookData.chapters || [];
	const targetMarkerLocations = buildTargetMarkerLocations(chapters);
	const misalignedChapterIds = new Set();
	
	if (!bookData.chapters || bookData.chapters.length === 0) {
		const noChaptersMessage = document.createElement('p');
		noChaptersMessage.className = 'px-8 py-6 text-base-content/60';
		noChaptersMessage.textContent = t('editor.noChaptersInBook'); // This translation key can be kept or updated.
		sourceFragment.appendChild(noChaptersMessage);
		targetFragment.appendChild(noChaptersMessage.cloneNode(true));
	} else {
		for (const chapter of chapters) {
			const {cleanedSourceContent, wasModified, misalignedMarkerNumbers} = synchronizeMarkers(
				chapter.source_content,
				chapter.target_content,
				chapter.id,
				targetMarkerLocations
			);

			if (misalignedMarkerNumbers.length > 0) {
				misalignedChapterIds.add(chapter.id.toString());
			}
			
			if (wasModified) {
				window.api.updateChapterField({chapterId: chapter.id, field: 'source_content', value: cleanedSourceContent});
			}
			
			// Use the cleaned content for rendering.
			const rawSourceContent = cleanedSourceContent || '';
			
			const finalSourceContent = processSourceContentForMarkers(rawSourceContent);
			
			const sourceHtml = sourceChapterTpl
				.replace(/{{id}}/g, chapter.id)
				.replace(/{{title}}/g, chapter.title)
				.replace(/{{source_word_count}}/g, chapter.source_word_count.toLocaleString())
				.replace(/{{words_label}}/g, t('common.words'))
				.replace(/{{sync_source_title}}/g, t('editor.syncScrollSourceToTarget'))
				.replace(/{{edit_label}}/g, t('common.edit'))
				.replace(/{{save_label}}/g, t('common.save'))
				.replace(/{{cancel_label}}/g, t('common.cancel'))
				.replace(/{{rename_label}}/g, t('editor.renameChapter'))
				.replace(/{{insert_above_label}}/g, t('editor.insertChapterAbove'))
				.replace(/{{insert_below_label}}/g, t('editor.insertChapterBelow'))
				.replace(/{{delete_label}}/g, t('editor.deleteChapter'))
				.replace('{{source_content}}', finalSourceContent);
			
			tempDiv.innerHTML = sourceHtml.trim();
			const sourceChapterWrapper = tempDiv.firstChild;
			sourceFragment.appendChild(sourceChapterWrapper);
			
			const targetHtml = targetChapterTpl
				.replace(/{{id}}/g, chapter.id)
				.replace(/{{title}}/g, chapter.title)
				.replace(/{{words_label}}/g, t('common.words'))
				.replace(/{{sync_target_title}}/g, t('editor.syncScrollTargetToSource'))
				.replace(/{{target_word_count}}/g, chapter.target_word_count.toLocaleString());
			
			tempDiv.innerHTML = targetHtml.trim();
			const targetChapterWrapper = tempDiv.firstChild;
			targetFragment.appendChild(targetChapterWrapper);
			
			const mount = targetChapterWrapper.querySelector('.js-target-content-editable');
			// Preserve the command endpoint used by toolbar/search integrations without an iframe.
			const contentWindow = {
				frameElement: mount,
				postMessage: message => queueMicrotask(() => editor.dispatch(message))
			};
			const editor = createChapterEditor(mount, (type, payload) => {
				window.dispatchEvent(new CustomEvent('chapter-editor-message', {
					detail: {source: contentWindow, data: {type, payload}}
				}));
			});
			chapterEditorViews.set(chapter.id.toString(), {mount, editor, contentWindow, isReady: true});
			const settings = getTypographySettings();
			editor.dispatch({type: 'updateTypography', payload: {styleProps: generateTypographyStyleProperties(settings), settings}});
			editor.dispatch({type: 'init', payload: {
				initialHtml: chapter.target_content || '', isEditable: true,
				chapterId: chapter.id, field: 'target_content', i18n: {}
			}});
		}
	}
	
	sourceContainer.innerHTML = '';
	targetContainer.innerHTML = '';
	sourceContainer.appendChild(sourceFragment);
	targetContainer.appendChild(targetFragment);
	setupEditorialReviews(window.routeParams.bookId, chapterEditorViews);
    setupTranslationReview(window.routeParams.bookId, chapterEditorViews, {activeChapter: () => activeChapterId, beforeRun: async () => { debouncedContentSave.cancel(); await Promise.all([...pendingChapterSaves]); }});
	
	sourceContainer.querySelectorAll('a.translation-marker-link').forEach(link => {
		if (link.textContent.trim() === '') {
			link.remove();
		}
	});
	
	applyTranslationsTo(sourceContainer);
	applyTranslationsTo(targetContainer);

	const sectionWarnings = getSectionWarnings(chapters, misalignedChapterIds);
	if (sectionWarnings.length > 0) {
		window.showAlert(sectionWarnings.join('\n\n'), t('editor.sectionWarnings.title'));
	}
}

function populateNavDropdown(bookData) {
	const navDropdown = document.getElementById('js-chapter-nav-dropdown');
	navDropdown.innerHTML = '';
	
	if (bookData.chapters?.length > 0) {
		bookData.chapters.forEach(chapter => {
			const option = new Option(chapter.title?.trim() ? ` ${chapter.title}` : `${chapter.chapter_order}. ...`, chapter.id);
			navDropdown.appendChild(option);
		});
	}
	
	navDropdown.addEventListener('change', () => scrollToChapter(navDropdown.value, setActiveChapterId));
}

function finishPageLoading() {
	document.getElementById('chapter-loading-overlay')?.remove();
	document.body.setAttribute('aria-busy', 'false');
}

const nextPaint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

async function initializeView(bookId, bookData, initialChapterId) {
	if (viewInitialized || viewInitializing) return;
	viewInitializing = true;
	try {
		if (document.readyState !== 'complete') {
			await new Promise(resolve => window.addEventListener('load', resolve, {once: true}));
		}
		await document.fonts.ready;
		// Allow chapter layout to settle before restoring the scroll position.
		await nextPaint();
		const sourceContainer = document.getElementById('js-source-column-container');
		const targetContainer = document.getElementById('js-target-column-container');
		if (!restoreScrollPositions(bookId, sourceContainer, targetContainer)) {
			const chapterToLoad = initialChapterId || bookData.chapters[0]?.id;
			if (chapterToLoad) {
				document.getElementById('js-chapter-nav-dropdown').value = chapterToLoad;
				scrollToChapter(chapterToLoad, setActiveChapterId, 'instant');
			}
		}
		await nextPaint();
		viewInitialized = true;
	} catch (error) {
		console.error('Failed to restore editor position:', error);
		window.showAlert(t('editor.errorLoadManuscript', {message: error.message}));
	} finally {
		viewInitializing = false;
		finishPageLoading();
	}
}

// NEW SECTION START: Non-disruptive update helper triggers
function updateTmStatusIndicator() {
	const tmStatusEl = document.getElementById('js-tm-status');
	if (!tmStatusEl) return;
	tmStatusEl.textContent = '';
}

async function processPendingTranslationMemory(bookId) {
	if (isTmUpdateActive || !bookId) return;
	isTmUpdateActive = true;
	try {
		await window.api.translationMemoryGenerateInBackground(bookId);
	} finally {
		isTmUpdateActive = false;
	}
}
// NEW SECTION END

// --- Main Initialization ---
document.addEventListener('DOMContentLoaded', async () => {
	try {
		await initI18n();
	} catch (error) {
		finishPageLoading();
		console.error('Failed to initialize editor language:', error);
		return;
	}
	
	document.getElementById('js-refresh-page-btn')?.addEventListener('click', () => window.location.reload());
	
	// MODIFIED: Read parameters from window.routeParams instead of parsing URL
	const bookId = window.routeParams?.bookId || null;
	const initialChapterId = window.routeParams?.chapterId || null;
	
	window.showAlert = (message, title = t('common.error')) => {
		const modal = document.getElementById('alert-modal');
		if (modal) {
			modal.querySelector('#alert-modal-title').textContent = title;
			modal.querySelector('#alert-modal-content').textContent = message;
			modal.showModal();
		} else {
			alert(message);
		}
	};
	
	if (!bookId) {
		finishPageLoading();
		document.body.innerHTML = `<p class="text-error p-8">${t('editor.errorProjectMissing')}</p>`;
		return;
	}
	
	document.body.dataset.bookId = bookId;
	
	// MODIFIED: Set the href for Codex and TM links dynamically
	const toolbarCodexBtn = document.getElementById('js-toolbar-codex-btn');
	const toolbarTmBtn = document.getElementById('js-toolbar-tm-btn');
	if (toolbarCodexBtn) {
		toolbarCodexBtn.href = `/codex/${bookId}`;
	}
	if (toolbarTmBtn) {
		toolbarTmBtn.addEventListener('click', (e) => {
			e.preventDefault();
			openTmModal();
		});
	}
	
	const chatDialog = document.getElementById('chat-dialog');
	const chatFrame = document.getElementById('chat-dialog-frame');
	document.getElementById('js-open-chat-btn')?.addEventListener('click', () => {
		if (!chatDialog || !chatFrame) return;
		if (chatFrame.src === 'about:blank' || !chatFrame.src.endsWith(`/chat/${bookId}`)) {
			chatFrame.src = `/chat/${bookId}`;
		}
		chatDialog.showModal();
	});
	
	const googleSearchBtn = document.getElementById('js-google-search-btn');
	googleSearchBtn?.addEventListener('mousedown', (event) => event.preventDefault());
	googleSearchBtn?.addEventListener('click', () => {
		const selectedText = getSearchableSelectionText();
		if (!selectedText) return;
		window.open(`https://www.google.com/search?q=${encodeURIComponent(selectedText)}`, '_blank', 'noopener');
	});
	
	try {
		const bookData = await window.api.getFullManuscript(bookId);
		if (!bookData || !bookData.title) throw new Error('Failed to load project data.');
		
		bookSourceLanguage = bookData.source_language || 'Source';
		bookTargetLanguage = bookData.target_language || 'Translation';
		
		document.title = t('editor.translating', {title: bookData.title});
		document.getElementById('js-book-title').textContent = bookData.title;
		showCodexStatus(bookData);
		
		const totalTargetWords = bookData.chapters?.reduce((sum, ch) => sum + ch.target_word_count, 0) || 0;
		document.getElementById('js-total-word-count').textContent = `${totalTargetWords.toLocaleString()} ${t('common.words')}`;
		
		const sourceContainer = document.getElementById('js-source-column-container');
		const targetContainer = document.getElementById('js-target-column-container');
		
		if (!bookData.chapters || bookData.chapters.length === 0) {
			const noContentHtml = `<div class="p-8 text-center text-base-content/70"><p>${t('editor.noProjectContent')}</p><p class="text-sm mt-2">${t('editor.noProjectContentHelp')}</p></div>`;
			sourceContainer.innerHTML = noContentHtml;
			targetContainer.innerHTML = noContentHtml;
			document.getElementById('js-chapter-nav-dropdown').disabled = true;
			finishPageLoading();
			return;
		}
		
		await renderManuscript(bookData);
		populateNavDropdown(bookData);
		
		setupTopToolbar({
			isChapterEditor: true,
			getActiveChapterId: () => activeChapterId,
			getSourceLanguage: () => bookSourceLanguage,
			getTargetLanguage: () => bookTargetLanguage,
			getChapterViews: (chapterId) => chapterEditorViews.get(chapterId.toString()),
			onOpenDictionary: () => handleOpenDictionaryWithSelection(getActiveEditor(), currentSourceSelection)
		});
		setupPromptEditor();
		setupTypographySettings({
			buttonId: 'typography-settings-btn',
			modalId: 'typography-settings-modal',
			formId: 'typography-settings-form',
			applyCallback: (styleProps, settings) => {
				chapterEditorViews.forEach(viewInfo => {
					if (viewInfo.isReady) {
						viewInfo.contentWindow.postMessage({
							type: 'updateTypography',
							payload: {styleProps, settings}
						}, window.location.origin);
					}
				});
				document.querySelectorAll('.js-source-column').forEach(col => {
					Object.entries(styleProps).forEach(([prop, value]) => col.style.setProperty(prop, value));
				});
			}
		});
		setupIntersectionObserver(setActiveChapterId);
		setupSpellcheckDropdown(chapterEditorViews);
		
		const searchAPI = setupSearch(chapterEditorViews, (handler) => {
			searchResultHandler = handler;
		});
		const searchReplaceAPI = setupSearchAndReplace(chapterEditorViews, (handler) => {
			searchReplaceResultHandler = handler;
		});
		
		setupShortcuts({
			searchAPI,
			searchReplaceAPI,
			getActiveEditor,
			getLastFocusedSourceEditor,
			chapterEditorViews
		});
		
		initDictionaryModal(bookId);
		initTmModal(bookId);
		
		document.body.addEventListener('dictionary:find-replace', (event) => {
			const {find, replace} = event.detail;
			if (searchReplaceAPI && searchReplaceAPI.openWithValues) {
				searchReplaceAPI.openWithValues(find, replace);
			}
		});
		
		if (!viewInitialized) {
			initializeView(bookId, bookData, initialChapterId);
		}
		
		const tmStatusEl = document.getElementById('js-tm-status');
		
		// MODIFIED: Retain standard state updates but prevent automated batch calls on page load / interval loops
		window.api.onTranslationMemoryProgressUpdate((update) => {
			if (update.error) {
				tmStatusEl.textContent = t('editor.translationMemory.status.error', {message: update.message});
			} else if (update.finished) {
				if (update.processedCount > 0) {
					tmStatusEl.textContent = t('editor.translationMemory.status.complete', {count: update.processedCount});
				} else {
					tmStatusEl.textContent = t('editor.translationMemory.status.complete_none');
				}
				setTimeout(() => {
					updateTmStatusIndicator(); // Restores changes indicator if other files remain modified
				}, 5000);
			} else if (update.processed !== undefined && update.total !== undefined) {
				tmStatusEl.textContent = t('editor.translationMemory.status.generating', {
					processed: update.processed,
					total: update.total
				});
			} else {
				// Fallback for general status messages like "Syncing..."
				tmStatusEl.textContent = update.message;
			}
		});
		
		setInterval(() => processPendingTranslationMemory(bookId), 60000);
		
		sourceContainer.addEventListener('scroll', () => debouncedSaveScroll(bookId, sourceContainer, targetContainer));
		targetContainer.addEventListener('scroll', () => debouncedSaveScroll(bookId, sourceContainer, targetContainer));
		
		const debouncedSelectionUiHandler = debounce(() => {
			const selection = window.getSelection();
			let isSourceSelectionHandled = false;
			if (selection?.rangeCount > 0 && !selection.isCollapsed) {
				const range = selection.getRangeAt(0);
				const checkNode = range.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer.parentElement : range.startContainer;
				if (checkNode.closest('.source-content-readonly')) {
					const selectedText = selection.toString().trim();
					if (selectedText.length > 0) {
						isSourceSelectionHandled = true;
						const wordCount = selectedText.split(/\s+/).filter(Boolean).length;
						document.getElementById('js-word-count').textContent = t('editor.wordsSelectedSource', {count: wordCount});
					}
				}
			}
			if (!isSourceSelectionHandled && !isTargetEditorElement(document.activeElement)) updateToolbarState(null);
		}, 100);
		
		document.addEventListener('selectionchange', () => {
			debouncedSelectionUiHandler();
			const selection = window.getSelection();
			let hasSourceSelection = false;
			let selectedText = '';
			let selectionRange = null;
			
			if (selection?.rangeCount > 0 && !selection.isCollapsed) {
				const range = selection.getRangeAt(0);
				const checkNode = range.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer.parentElement : range.startContainer;
				if (checkNode.closest('.source-content-readonly')) {
					selectedText = selection.toString().trim();
					if (selectedText.length > 0) {
						hasSourceSelection = true;
						selectionRange = range.cloneRange();
					}
				}
			}
			
			if (!hasSourceSelection && shouldPreserveSourceSelectionForTargetEditor()) {
				updateGoogleSearchButton();
				return;
			}
			
			currentSourceSelection = {text: selectedText, hasSelection: hasSourceSelection, range: selectionRange};
			if (hasSourceSelection) {
				currentTargetSelection = {text: '', hasSelection: false};
			}
			updateGoogleSearchButton();
			
			broadcastSourceSelectionState(hasSourceSelection);
		});
		
		sourceContainer.addEventListener('click', async (event) => {
			const target = event.target;
			const syncBtn = target.closest('.js-sync-scroll-btn');
			if (syncBtn) {
				event.preventDefault();
				syncChapterScroll(syncBtn.dataset.chapterId, syncBtn.dataset.direction);
				return;
			}
			
			const markerLink = target.closest('a.translation-marker-link');
			if (markerLink) {
				event.preventDefault();
				const chapterId = markerLink.closest('.manuscript-chapter-item').dataset.chapterId;
				const markerId = markerLink.dataset.markerId;
				const markerType = markerLink.dataset.markerType;
				if (markerId && chapterId && markerType) {
					scrollToTargetMarker(chapterId, markerId, markerType, chapterEditorViews);
				}
				return;
			}
			
			const chapterItem = target.closest('.manuscript-chapter-item');
			if (chapterItem) {
				const chapterId = chapterItem.dataset.chapterId;
				if (target.closest('.js-edit-source-btn')) await toggleSourceEditMode(chapterId, true);
				if (target.closest('.js-save-source-btn')) await saveSourceChanges(chapterId);
				if (target.closest('.js-cancel-source-btn')) await toggleSourceEditMode(chapterId, false);
			}
			
			const chapterActionBtn = target.closest('.js-chapter-action');
			if (chapterActionBtn) {
				const {action, chapterId} = chapterActionBtn.dataset;
				if (action === 'rename') {
					const currentTitle = chapterActionBtn.closest('.js-source-actions').parentElement.querySelector('h3').textContent.split('(')[0].trim();
					const newTitle = await window.showInputModal(t('editor.renameChapter'), t('editor.promptNewChapterTitle'), currentTitle);
					if (newTitle) {
						await window.api.renameChapter({chapterId, newTitle});
						window.location.reload();
					}
				} else if (action === 'delete') {
					if (await window.showConfirmationModal(t('editor.confirmDeleteChapter'), t('editor.deleteChapter')) === 'confirm') {
						await window.api.deleteChapter({chapterId});
						window.location.reload();
					}
				} else if (action === 'insert-above' || action === 'insert-below') {
					await window.api.insertChapter({chapterId, direction: action.replace('insert-', '')});
					window.location.reload();
				}
			}
			
			const contentDiv = target.closest('.source-content-readonly');
			if (contentDiv) {
				sourceContainer.querySelectorAll('.source-content-readonly').forEach(div => {
					if (div !== contentDiv) {
						div.contentEditable = false;
					}
				});
				contentDiv.contentEditable = true;
			}
		});
		
		sourceContainer.addEventListener('focusin', (event) => {
			const contentDiv = event.target.closest('.source-content-readonly');
			if (contentDiv) {
				lastFocusedSourceEditor = contentDiv;
			}
		});
		
		sourceContainer.addEventListener('beforeinput', (event) => {
			const contentDiv = event.target.closest('.source-content-readonly');
			if (contentDiv) {
				const chapterItem = contentDiv.closest('.manuscript-chapter-item');
				const saveBtn = chapterItem?.querySelector('.js-save-source-btn');
				if (saveBtn && saveBtn.classList.contains('hidden')) {
					event.preventDefault();
				}
			}
		});
		
		targetContainer.addEventListener('pointerdown', (event) => {
			if (!isTargetEditorElement(event.target)) return;
			isTargetEditorPointerDown = true;
			setTimeout(() => {
				isTargetEditorPointerDown = false;
			}, 300);
		});
		
		targetContainer.addEventListener('click', (event) => {
			const syncBtn = event.target.closest('.js-sync-scroll-btn');
			if (syncBtn) {
				event.preventDefault();
				syncChapterScroll(syncBtn.dataset.chapterId, syncBtn.dataset.direction);
			}
		});
		
		window.api?.onManuscriptScrollToChapter((event, chapterId) => {
			if (chapterId) {
				scrollToChapter(chapterId, setActiveChapterId);
				document.getElementById('js-chapter-nav-dropdown').value = chapterId;
			}
		});
		
		window.addEventListener('chapter-editor-message', ({detail: event}) => {
			if (!Array.from(chapterEditorViews.values()).some(view => view.contentWindow === event.source)) return;
			
			const {type, payload} = event.data;
			const sourceWindow = event.source;
			
			switch (type) {
				case 'editorFocused':
					setActiveEditor(sourceWindow);
					setActiveContentWindow(sourceWindow);
					updateToolbarState(payload.state);
					currentTargetSelection = {
						text: (payload.selectedText || payload.state?.selectionText || '').trim(),
						hasSelection: Boolean((payload.selectedText || payload.state?.selectionText || '').trim())
					};
					if (currentTargetSelection.hasSelection) {
						currentSourceSelection = {text: '', hasSelection: false, range: null};
						broadcastSourceSelectionState(false);
					}
					updateGoogleSearchButton();
					setActiveChapterId(payload.chapterId, (id) => {
						document.getElementById('js-chapter-nav-dropdown').value = id;
					});
					break;
				case 'editorBlurred':
					setTimeout(() => {
						if (getActiveEditor() !== sourceWindow || document.activeElement.closest('.js-target-content-editable')) return;
						if (document.activeElement.closest('#top-toolbar') || document.activeElement.closest('.modal')) return;
						setActiveEditor(null);
						setActiveContentWindow(null);
						updateToolbarState(null);
					}, 100);
					break;
				case 'stateUpdate':
					if (getActiveEditor() === sourceWindow) updateToolbarState(payload.state);
					currentTargetSelection = {
						text: (payload.selectedText || payload.state?.selectionText || '').trim(),
						hasSelection: Boolean((payload.selectedText || payload.state?.selectionText || '').trim())
					};
					if (currentTargetSelection.hasSelection) {
						currentSourceSelection = {text: '', hasSelection: false, range: null};
						broadcastSourceSelectionState(false);
					}
					updateGoogleSearchButton();
					break;
				case 'contentChanged':
					debouncedContentSave(payload);
					break;
				case 'scrollToCoordinates': {
					const viewInfo = Array.from(chapterEditorViews.values()).find(v => v.contentWindow === event.source);
					if (viewInfo) {
						const mountRect = viewInfo.mount.getBoundingClientRect();
						const containerRect = targetContainer.getBoundingClientRect();
						const scrollPosition = targetContainer.scrollTop + (mountRect.top - containerRect.top) + payload.top - 100;
						targetContainer.scrollTo({top: scrollPosition, behavior: 'smooth'});
					}
					break;
				}
				case 'search:results':
					if (searchResultHandler) searchResultHandler(payload);
					break;
				case 'search-replace:results':
				case 'search-replace:replaced':
				case 'search-replace:replacedAll':
					if (searchReplaceResultHandler) searchReplaceResultHandler(type, payload);
					break;
				case 'markerClicked': {
					const {markerId, markerType} = payload;
					scrollToSourceMarker(markerId, markerType);
					break;
				}
				case 'requestTranslation': {
					const viewInfo = Array.from(chapterEditorViews.values()).find(v => v.contentWindow === sourceWindow);
					if (!viewInfo || !currentSourceSelection.hasSelection) return;
					
					const context = {
						selectedText: currentSourceSelection.text,
						sourceSelectionRange: currentSourceSelection.range,
						languageForPrompt: bookSourceLanguage,
						targetLanguage: bookTargetLanguage,
						activeEditorView: sourceWindow,
						editorInterface: createIframeEditorInterface(sourceWindow),
						chapterId: viewInfo.mount.dataset.chapterId,
						bookId: bookId,
						insertionPoint: {from: payload.from, to: payload.to}
					};
					openPromptEditor(context, 'translate');
					break;
				}
				case 'shortcut:find':
					if (searchReplaceAPI.isHidden()) {
						searchAPI.toggle(true);
					}
					break;
				case 'shortcut:find-replace':
					searchReplaceAPI.toggle(true);
					break;
				case 'shortcut:focus-source':
					if (lastFocusedSourceEditor) {
						lastFocusedSourceEditor.focus();
					} else {
						const sourceContainer = document.getElementById('js-source-column-container');
						const firstEditor = sourceContainer.querySelector('.source-content-readonly');
						if (firstEditor) {
							firstEditor.focus();
						} else {
							sourceContainer.focus({preventScroll: true});
						}
					}
					break;
				case 'shortcut:focus-target':
					sourceWindow.postMessage({type: 'focusEditor'}, window.location.origin);
					break;
			}
		});
		
	} catch (error) {
		console.error('Failed to load manuscript data:', error);
		finishPageLoading();
		document.body.innerHTML = `<p class="p-8 text-error">${t('editor.errorLoadManuscript', {message: error.message})}</p>`;
	}
});
