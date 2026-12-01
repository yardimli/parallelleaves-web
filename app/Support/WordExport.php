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
        $content = EditorialMarkers::strip($content);
        $html = "<html><head><meta charset='utf-8'></head><body>{$content}</body></html>";
        $document = new DOMDocument();
        $previous = libxml_use_internal_errors(true);
        try {
            $document->loadHTML('<?xml encoding="UTF-8">' . $html);
            $xpath = new DOMXPath($document);
            // The exporter wraps the manuscript in a div, separate from title and byline.
            // Indent only the first line; remove Word's default space before/after paragraphs.
            foreach ($xpath->query('//body/div//p[not(ancestor::li)]') as $paragraph) {
                $style = $paragraph->getAttribute('style');
                if (!preg_match('/(?:^|;)\s*text-indent\s*:/i', $style)) {
                    $style = rtrim($style, "; \t\n\r") . ";text-indent:{$points}pt;";
                }
                $style = preg_replace('/(?:^|;)\s*(?:margin-top|margin-bottom|margin-block(?:-start|-end)?|mso-margin-top-alt|mso-margin-bottom-alt)\s*:[^;]*/i', '', $style);
                $paragraph->setAttribute('style', trim($style, "; \t\n\r")
                    . ';margin-top:0pt;margin-bottom:0pt;mso-margin-top-alt:0pt;mso-margin-bottom-alt:0pt;');
            }
            return $document->saveHTML($document->documentElement);
        } finally {
            libxml_clear_errors();
            libxml_use_internal_errors($previous);
        }
    }
}
