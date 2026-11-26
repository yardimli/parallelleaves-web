<?php

namespace App\Support;

use DOMDocument;
use DOMXPath;

class WordExport
{
    public static function format(string $content, string $indent = '1.5em'): string
    {
        // Word's default body size is 12pt. Use explicit points rather than editor CSS variables.
        $points = ['0' => 0, '1.5em' => 18, '2em' => 24, '2.5em' => 30][$indent] ?? 18;
        $html = "<html><head><meta charset='utf-8'></head><body>{$content}</body></html>";
        $document = new DOMDocument();
        $previous = libxml_use_internal_errors(true);
        try {
            $document->loadHTML('<?xml encoding="UTF-8">' . $html);
            $xpath = new DOMXPath($document);
            // Match the editor's p + p rule, without indenting headings or the byline.
            foreach ($xpath->query('//p[preceding-sibling::*[1][self::p]]') as $paragraph) {
                $style = $paragraph->getAttribute('style');
                if (!preg_match('/(?:^|;)\s*text-indent\s*:/i', $style)) {
                    $paragraph->setAttribute('style', rtrim($style, "; \t\n\r") . ";text-indent:{$points}pt;");
                }
            }
            return $document->saveHTML($document->documentElement);
        } finally {
            libxml_clear_errors();
            libxml_use_internal_errors($previous);
        }
    }
}
