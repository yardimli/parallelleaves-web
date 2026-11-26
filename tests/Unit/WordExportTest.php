<?php

namespace Tests\Unit;

use App\Support\WordExport;
use DOMDocument;
use PHPUnit\Framework\TestCase;

class WordExportTest extends TestCase
{
    public function test_manuscript_has_first_line_indents_without_paragraph_spacing(): void
    {
        $document = new DOMDocument();
        $document->loadHTML(WordExport::format('<h1>Title</h1><p>Author</p><div><p>First</p><p style="text-align:justify;margin-top:12pt;margin-bottom:12pt">Second <em>italic</em></p><h2>Heading</h2><p>Restart</p><p style="text-indent:9pt">Custom</p></div>', '2em'));
        $paragraphs = $document->getElementsByTagName('p');
        $this->assertSame('', $paragraphs[0]->getAttribute('style'));
        foreach ([1, 2, 3, 4] as $index) {
            $style = $paragraphs[$index]->getAttribute('style');
            $this->assertStringContainsString('text-indent:' . ($index === 4 ? 9 : 24) . 'pt;', $style);
            $this->assertStringContainsString('margin-top:0pt;', $style);
            $this->assertStringContainsString('margin-bottom:0pt;', $style);
            $this->assertStringNotContainsString('12pt', $style);
        }
        $this->assertStringContainsString('text-align:justify;', $paragraphs[2]->getAttribute('style'));
        $this->assertSame('italic', $document->getElementsByTagName('em')[0]->textContent);
    }

    public function test_default_disabled_and_invalid_indents(): void
    {
        $content = '<div><p>First</p><p>Second</p></div>';
        $this->assertStringContainsString('text-indent:18pt;', WordExport::format($content));
        $this->assertStringContainsString('text-indent:0pt;', WordExport::format($content, '0'));
        $this->assertStringContainsString('text-indent:18pt;', WordExport::format($content, 'invalid'));
    }
}
