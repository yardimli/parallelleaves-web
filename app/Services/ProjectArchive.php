<?php

namespace App\Services;

use App\Models\UserBook;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\ValidationException;
use ZipArchive;

/** Import a portable translation project as a new, user-owned book. */
class ProjectArchive
{
    public function read(string $path): array
    {
        $zip = new ZipArchive();
        if ($zip->open($path) !== true) $this->invalid('Cannot open this ZIP archive.');
        try {
            $total = 0; $names = [];
            if ($zip->numFiles > 1000) $this->invalid('Too many archive entries.');
            for ($i = 0; $i < $zip->numFiles; $i++) {
                $stat = $zip->statIndex($i); $name = $stat['name'];
                if (isset($names[$name]) || str_contains($name, '\\') || str_starts_with($name, '/') || preg_match('~(^|/)\.\.(/|$)|^[A-Za-z]:~', $name)) $this->invalid('Unsafe or duplicate archive path.');
                $names[$name] = true; $total += $stat['size'];
                if ($stat['size'] > 20 * 1024 * 1024 || $total > 80 * 1024 * 1024) $this->invalid('The expanded archive is too large.');
            }
            $read = function (string $name) use ($zip) {
                $raw = $zip->getFromName($name);
                if ($raw === false) $this->invalid("Missing $name.");
                try { $data = json_decode($raw, true, 64, JSON_THROW_ON_ERROR); }
                catch (\JsonException $e) { $this->invalid("Invalid JSON in $name."); }
                if (!is_array($data)) $this->invalid("Invalid object in $name.");
                return $data;
            };
            $manifest = $read('manifest.json');
            if (($manifest['format'] ?? '') !== 'parallel-leaves-project' || !in_array(($manifest['version'] ?? null), [1, 2], true)) $this->invalid('Unsupported project archive format or version.');
            $data = ['book' => $read('book.json'), 'chapters' => $read('chapters.json'), 'blocks' => $read('book-blocks.json'), 'memory' => $read('translation-memory.json')];
            $data['reviews'] = ($manifest['version'] === 2 || isset($names['editorial-reviews.json'])) ? $read('editorial-reviews.json') : [];
            Validator::make($data, [
                'reviews'=>'present|array|max:10000',
                'reviews.*.review_key'=>'required|string|regex:/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/|distinct',
                'reviews.*.chapter_order'=>'required|integer|min:1',
                'reviews.*.note'=>'required|string|max:10000',
                'reviews.*.source_quote'=>'nullable|string|max:50000',
                'reviews.*.target_quote'=>'nullable|string|max:50000',
                'reviews.*.origin'=>'required|in:human_reference,translation,project_policy',
                'reviews.*.status'=>'required|in:open,resolved',
                'reviews.*.resolution_note'=>'nullable|string|max:10000',
                'book.title' => 'required|string|max:255', 'book.author' => 'nullable|string|max:255',
                'book.source_language' => 'required|string|max:100', 'book.target_language' => 'required|string|max:100',
                'book.codex_content' => 'required|string|max:200000', 'book.style_analysis_content' => 'required|string|max:200000',
                'chapters' => 'required|array|min:1|max:1000', 'chapters.*.title' => 'required|string|max:255',
                'chapters.*.source_content' => 'required|string|max:500000', 'chapters.*.target_content' => 'present|string|max:500000',
                'chapters.*.chapter_order' => 'required|integer|min:1|distinct',
                'chapters.*.status' => 'required|in:draft,human_translation_required',
                'blocks' => 'required|array|min:1|max:1000', 'blocks.*.marker_id' => 'required|integer|min:1|distinct',
                'blocks.*.source_text' => 'required|string|max:500000', 'blocks.*.target_text' => 'present|string|max:500000',
                'memory' => 'present|array|max:20000', 'memory.*.source_sentence' => 'required|string|max:100000',
                'memory.*.original_target_sentence' => 'required|string|max:100000',
            ])->validate();
            if (count($data['blocks']) !== count($data['chapters'])) $this->invalid('Every translation block needs one ordered chapter.');
            usort($data['chapters'], fn ($a, $b) => $a['chapter_order'] <=> $b['chapter_order']);
            usort($data['blocks'], fn ($a, $b) => $a['marker_id'] <=> $b['marker_id']);
            foreach ($data['chapters'] as $i => &$chapter) {
                $id = $i + 1;
                if ($chapter['chapter_order'] !== $id || $data['blocks'][$i]['marker_id'] !== $id) $this->invalid('Block and chapter numbering must be contiguous, starting at one.');
                foreach (['source_content', 'target_content'] as $field) $chapter[$field] = $this->safeHtml($chapter[$field]);
                // Rebuild block text from the displayed HTML, never trust a second divergent copy.
                $plain = fn ($html) => trim(\App\Support\EditorialMarkers::strip(preg_replace('/\[\[#\d+\]\]|\{\{#\d+\}\}/', '', html_entity_decode(strip_tags(str_replace(['</p>', '<br>', '<br/>', '<br />'], ["</p>\n", "\n", "\n", "\n"], $html)), ENT_QUOTES | ENT_HTML5, 'UTF-8'))));
                $data['blocks'][$i]['source_text'] = $plain($chapter['source_content']);
                $data['blocks'][$i]['target_text'] = $plain($chapter['target_content']);
            }
            unset($chapter);
            $reviewMap = [];
            foreach ($data['reviews'] as $review) {
                $order = $review['chapter_order'];
                $chapter = $data['chapters'][$order - 1] ?? null;
                if (!$chapter) $this->invalid('Review points to a missing block.');
                $marker = '[[!' . $review['review_key'] . ']]';
                if (!str_contains($chapter['source_content'], $marker) || ($chapter['target_content'] !== '' && !str_contains($chapter['target_content'], $marker))) $this->invalid('Review marker is missing from its source or target block.');
                $reviewMap[$review['review_key']] = $order;
            }
            foreach ($data['chapters'] as $chapter) {
                foreach (['source_content', 'target_content'] as $field) {
                    foreach (\App\Support\EditorialMarkers::keys($chapter[$field]) as $key) {
                        if (($reviewMap[$key] ?? null) !== $chapter['chapter_order']) $this->invalid('Unknown review marker or marker in the wrong block.');
                    }
                }
            }
            return $data;
        } finally { $zip->close(); }
    }

    public function import(array $data, int $userId): UserBook
    {
        if (!empty($data['reviews']) && !\Illuminate\Support\Facades\Schema::hasTable('editorial_reviews')) $this->invalid('Run php artisan migrate on the server before importing this project: editorial_reviews is missing.');
        return DB::transaction(function () use ($data, $userId) {
            $meta = $data['book'];
            $book = UserBook::create([
                'user_id' => $userId, 'title' => $meta['title'], 'author' => $meta['author'] ?? null,
                'source_language' => $meta['source_language'], 'target_language' => $meta['target_language'],
                'status' => 'draft', 'codex_content' => $meta['codex_content'], 'codex_status' => 'complete',
                'style_analysis_content' => $meta['style_analysis_content'], 'style_analysis_status' => 'complete',
                'style_analysis_percent' => 100,
            ]);
            $chapterIds = [];
            foreach ($data['chapters'] as $chapter) {
                $createdChapter = $book->chapters()->create(array_intersect_key($chapter, array_flip(['title', 'source_content', 'target_content', 'status', 'chapter_order'])));
                $chapterIds[$chapter['chapter_order']] = $createdChapter->id;
            }
            foreach ($data['reviews'] ?? [] as $review) {
                DB::table('editorial_reviews')->insert(array_intersect_key($review, array_flip(['review_key','note','source_quote','target_quote','origin','status','resolution_note'])) + [
                    'book_id'=>$book->id, 'chapter_id'=>$chapterIds[$review['chapter_order']], 'created_at'=>now(), 'updated_at'=>now(),
                ]);
            }
            foreach ($data['blocks'] as $block) {
                DB::table('user_book_blocks')->insert([
                    'book_id' => $book->id, 'marker_id' => $block['marker_id'],
                    'source_text' => $block['source_text'], 'target_text' => $block['target_text'],
                    'machine_target_text' => $block['target_text'], 'is_analyzed' => 0,
                ]);
            }
            // Reference memories are separate from new-book draft blocks. Zero denotes an unattached reference.
            foreach ($data['memory'] as $row) {
                DB::table('user_books_translation_memory')->insert([
                    'book_id' => $book->id, 'block_id' => 0, 'source_sentence' => $row['source_sentence'],
                    // This is the app's usable/current target field, not an approval flag.
                    'original_target_sentence' => $row['original_target_sentence'], 'edited_target_sentence' => $row['original_target_sentence'],
                ]);
            }
            return $book;
        });
    }

    private function safeHtml(string $html): string
    {
        $dom = new \DOMDocument();
        $previous = libxml_use_internal_errors(true);
        try { $dom->loadHTML('<?xml encoding="UTF-8"><div>' . $html . '</div>', LIBXML_NONET | LIBXML_HTML_NODEFDTD); }
        finally { libxml_clear_errors(); libxml_use_internal_errors($previous); }
        $allowed = ['p','br','strong','b','em','i','u','s','blockquote','h1','h2','h3','ul','ol','li','sup','sub'];
        $render = function ($node) use (&$render, $allowed): string {
            if ($node instanceof \DOMText) return htmlspecialchars($node->nodeValue, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
            if (!($node instanceof \DOMElement)) return '';
            $tag = strtolower($node->tagName);
            if (in_array($tag, ['script','style','iframe','object','svg','math','form','input','button','img','link','meta'], true)) return '';
            $inner = ''; foreach ($node->childNodes as $child) $inner .= $render($child);
            if (!in_array($tag, $allowed, true)) return $inner;
            return $tag === 'br' ? '<br>' : "<$tag>$inner</$tag>";
        };
        return $render($dom->documentElement);
    }

    private function invalid(string $message): never
    {
        throw ValidationException::withMessages(['archive' => $message]);
    }
}
