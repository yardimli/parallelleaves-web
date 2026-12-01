<?php
namespace App\Support;

final class TranslationProgress
{
    /** Source markers define the workload, even when target blocks are missing. */
    public static function counts(string $source, string $target): array
    {
        $source = self::text($source);
        $target = self::text($target);
        preg_match_all('/\[\[#(\d+)\]\]/', $source, $starts);
        $sourceIds = array_unique($starts[1]);
        if (!$sourceIds) {
            // Legacy chapters without block markers are one unit, never a word ratio.
            $total = self::hasContent($source) ? 1 : 0;
            return ['source' => $total, 'translated' => $total && self::hasContent($target) ? 1 : 0];
        }
        preg_match_all('/\[\[#(\d+)\]\]((?:(?!\[\[#\d+\]\]).)*?)\{\{#\1\}\}/s', $target, $blocks, PREG_SET_ORDER);
        $translated = [];
        foreach ($blocks as $block) {
            if (in_array($block[1], $sourceIds, true) && self::hasContent($block[2])) {
                $translated[$block[1]] = true;
            }
        }
        return ['source' => count($sourceIds), 'translated' => count($translated)];
    }


    /** Aggregate paired words, excluding source blocks that have no translation. */
    public static function wordDifference(iterable $chapters): ?float
    {
        $sourceWords = 0; $targetWords = 0;
        foreach ($chapters as $chapter) {
            $source = self::text($chapter['source_content'] ?? '');
            $target = self::text($chapter['target_content'] ?? '');
            if (!preg_match('/\[\[#\d+\]\]/', $source)) {
                $pairs = self::hasContent($source) && self::hasContent($target) ? [[$source, $target]] : [];
            } else {
                $pattern = '/\[\[#(\d+)\]\]((?:(?!\[\[#\d+\]\]).)*?)\{\{#\1\}\}/s';
                preg_match_all($pattern, $source, $sources, PREG_SET_ORDER);
                preg_match_all($pattern, $target, $targets, PREG_SET_ORDER);
                $targetMap = [];
                foreach ($targets as $block) if (self::hasContent($block[2])) $targetMap[$block[1]] = $block[2];
                $pairs = []; $seen = [];
                foreach ($sources as $block) {
                    if (!isset($seen[$block[1]]) && isset($targetMap[$block[1]])) {
                        $pairs[] = [$block[2], $targetMap[$block[1]]];
                        $seen[$block[1]] = true;
                    }
                }
            }
            foreach ($pairs as [$original, $translation]) {
                $sourceWords += self::words($original);
                $targetWords += self::words($translation);
            }
        }
        return $sourceWords > 0 ? round(($targetWords - $sourceWords) / $sourceWords * 100, 1) : null;
    }

    private static function words(string $text): int
    {
        $text = EditorialMarkers::strip($text);
        $text = preg_replace('/\[\[#\d+\]\]|\{\{#\d+\}\}/', '', $text);
        return count(preg_split('/[\s\p{Z}\x{200B}\x{FEFF}]+/u', trim($text), -1, PREG_SPLIT_NO_EMPTY));
    }

    private static function text(string $html): string
    {
        $html = preg_replace('/<(script|style)\b[^>]*>.*?<\/\1>/is', '', $html);
        $html = preg_replace('/<br\s*\/?>|<\/(?:p|div|li|h[1-6])>/i', "\n", $html);
        return html_entity_decode(strip_tags($html), ENT_QUOTES | ENT_HTML5, 'UTF-8');
    }

    private static function hasContent(string $text): bool
    {
        $text = EditorialMarkers::strip($text);
        $text = preg_replace('/\[\[#\d+\]\]|\{\{#\d+\}\}/', '', $text);
        return preg_match('/[^\s\p{Z}\x{200B}\x{FEFF}]/u', $text) === 1;
    }
}
