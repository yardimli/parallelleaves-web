<?php
namespace App\Support;
final class EditorialMarkers {
    public const PATTERN = '/\[\[!([A-Za-z0-9][A-Za-z0-9_-]{0,63})\]\]/';
    public static function strip(string $text): string { return preg_replace(self::PATTERN, '', $text); }
    public static function retainExisting(string $text, int $bookId): string {
        if (!str_contains($text, '[[!') || !\Illuminate\Support\Facades\Schema::hasTable('editorial_reviews')) return $text;
        $keys = array_fill_keys(\Illuminate\Support\Facades\DB::table('editorial_reviews')->where('book_id', $bookId)->pluck('review_key')->all(), true);
        return preg_replace_callback(self::PATTERN, fn ($m) => isset($keys[$m[1]]) ? $m[0] : '', $text);
    }
    public static function keys(string $text): array {
        preg_match_all(self::PATTERN, $text, $matches);
        return array_values(array_unique($matches[1]));
    }
}
