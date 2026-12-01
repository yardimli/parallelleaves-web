import {t} from './i18n.js';
import {getTypographySettings, generateTypographyStyleProperties} from './book-editor/typography-settings.js';

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({
	'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]));

/**
 * Handles the entire process of exporting a book to a DOCX file.
 * @param {number} bookId - The ID of the book to export.
 */
export async function exportBook(bookId) {
	try {
		// 1. Fetch all necessary data from the main process.
		const result = await window.api.getBookForExport(bookId);
		if (!result.success) {
			throw new Error(result.message);
		}
		const book = result.data;
		
		// 2. Construct a single HTML string from the book data.
		let htmlContent = `<h1>${escapeHtml(book.title)}</h1>`;
		if (book.author) {
			htmlContent += `<p><em>by ${escapeHtml(book.author)}</em></p>`;
		}
		
		// Translator-made splits should flow continuously in the exported manuscript.
		htmlContent += '<div>';
		book.chapters.forEach(chapter => {
			const content = chapter.target_content || '<p><em>(No content)</em></p>';
			// Clean markers from the final output.
			const cleanedContent = content.replace(/\[\[![A-Za-z0-9][A-Za-z0-9_-]{0,63}\]\]/g, '').replace(/(\[\[#\d+\]\])|(\{\{#\d+\}\})/g, '');
			htmlContent += cleanedContent;
		});
		htmlContent += '</div>';
		
		// 3. Send the constructed HTML, target language, and localized dialog strings to the main process.
		const now = new Date();
		const pad = value => String(value).padStart(2, '0');
		const exportedAt = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
		const exportResult = await window.api.exportBookToDocx({
			title: book.title,
			author: book.author,
			exportedAt,
			htmlContent: htmlContent,
			targetLanguage: book.target_language,
			paragraphIndent: generateTypographyStyleProperties(getTypographySettings())['--editor-text-indent'],
			dialogStrings: {
				title: t('export.exportDialogTitle'),
				message: t('export.exportDialogMessage', {title: book.title}),
				detail: t('export.exportDialogDetail'), // {filePath} is a placeholder for the main process
				openFolder: t('export.exportDialogOpenFolder'),
				ok: t('export.exportDialogOK'),
			},
		});
		
		if (!exportResult.success) {
			if (exportResult.message !== 'Export cancelled by user.') {
				throw new Error(exportResult.message);
			}
		}
		
	} catch (error) {
		console.error('Export failed:', error);
		window.showAlert(
			t('export.exportErrorMessage', {message: error.message}),
			t('export.exportErrorTitle')
		);
	}
}
