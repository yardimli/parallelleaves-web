<?php
namespace App\Support;
final class EditorialMarkers {
    public const PATTERN = '/\[\[!([A-Za-z0-9][A-Za-z0-9_-]{0,63})\]\]/';
    public static function strip(string $text): string { return preg_replace(self::PATTERN, '', $text); }
    public static function keys(string $text): array {
        preg_match_all(self::PATTERN, $text, $matches);
        return array_values(array_unique($matches[1]));
    }
}
