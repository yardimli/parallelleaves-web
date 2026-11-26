<?php

namespace App\Support;

class FrontendAsset
{
    public static function url(string $path): string
    {
        $path = '/' . ltrim($path, '/');
        $filename = public_path('dist/manifest.json');
        $manifest = is_file($filename)
            ? json_decode(file_get_contents($filename), true)
            : [];

        // Allow an unbuilt development checkout to use the original files.
        return $manifest[$path] ?? $path;
    }
}
