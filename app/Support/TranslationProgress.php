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

    private static function text(string $html): string
    {
        $html = preg_replace('/<(script|style)\b[^>]*>.*?<\/\1>/is', '', $html);
        return html_entity_decode(strip_tags($html), ENT_QUOTES | ENT_HTML5, 'UTF-8');
    }

    private static function hasContent(string $text): bool
    {
        $text = EditorialMarkers::strip($text);
        $text = preg_replace('/\[\[#\d+\]\]|\{\{#\d+\}\}/', '', $text);
        return preg_match('/[^\s\p{Z}\x{200B}\x{FEFF}]/u', $text) === 1;
    }
}
